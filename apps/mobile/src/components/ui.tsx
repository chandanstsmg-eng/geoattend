/**
 * iamin365 component library. Every screen is built from these, so the whole app speaks one visual language:
 * typography and whitespace first, white surfaces with a hairline, colour for meaning, motion for feedback.
 * The props of the original components are unchanged; new ones are additive.
 */
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { Text } from './text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AlertCircle, AlertTriangle, CheckCircle2, ChevronRight, Eye, EyeOff, Info, RefreshCw, type LucideProps } from 'lucide-react-native';
import { colors, elevation, family, GUTTER, motion, radius, space, toneColors, TOUCH, type, type Tone } from '../lib/theme';
import { haptic } from '../lib/feedback';
import { FadeIn, PressableScale, Skeleton, ease } from './motion';
import { Symbol } from './brand';
import { useStatusBar } from './chrome';

export type Icon = ComponentType<LucideProps>;

// ── Layout ──────────────────────────────────────────────────────────────────────────────────────────────────────

export function Screen({
  children,
  refreshing,
  onRefresh,
  scroll = true,
  edges = ['bottom'],
  bg = colors.bg,
  contentStyle,
  statusBar = 'dark',
}: {
  children: ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  scroll?: boolean;
  edges?: ('top' | 'bottom' | 'left' | 'right')[];
  bg?: string;
  contentStyle?: StyleProp<ViewStyle>;
  /** Status-bar icons while this page is focused: dark on the light canvas (default), light under a dark header. */
  statusBar?: 'dark' | 'light';
}) {
  useStatusBar(statusBar);
  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: bg }]} edges={edges}>
      {scroll ? (
        <ScrollView
          contentContainerStyle={[styles.content, contentStyle]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          refreshControl={
            onRefresh ? (
              <RefreshControl
                refreshing={!!refreshing}
                onRefresh={() => {
                  haptic.select();
                  onRefresh();
                }}
                tintColor={colors.navy}
                colors={[colors.navy, colors.signal]}
                progressBackgroundColor={colors.white}
              />
            ) : undefined
          }
        >
          {children}
        </ScrollView>
      ) : (
        <View style={[styles.content, { flex: 1 }, contentStyle]}>{children}</View>
      )}
    </SafeAreaView>
  );
}

/** A white surface. `tone` turns it into a soft, borderless tinted panel for states. */
export function Card({ children, style, tone, flat }: { children: ReactNode; style?: StyleProp<ViewStyle>; tone?: Tone; flat?: boolean }) {
  const t = tone && tone !== 'neutral' ? toneColors[tone] : null;
  return <View style={[styles.card, !flat && !t && elevation.rest, t && { backgroundColor: t.bg, borderColor: t.border }, style]}>{children}</View>;
}

/** An overline label that introduces a group of content (instead of wrapping it in yet another box). */
export function SectionHeader({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return (
    <View style={styles.sectionHeader}>
      <Text style={styles.overline} accessibilityRole="header">
        {title.toUpperCase()}
      </Text>
      {action && onAction ? (
        <Pressable onPress={onAction} hitSlop={12} accessibilityRole="button" accessibilityLabel={action}>
          <Text style={styles.sectionAction}>{action}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function Divider({ inset = 0 }: { inset?: number }) {
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginLeft: inset }} />;
}

export function Gap({ size = space.md }: { size?: number }) {
  return <View style={{ height: size }} />;
}

// ── Type ────────────────────────────────────────────────────────────────────────────────────────────────────────

export function H1({ children, color }: { children: ReactNode; color?: string }) {
  return (
    <Text style={[styles.h1, color ? { color } : null]} accessibilityRole="header">
      {children}
    </Text>
  );
}
export function H2({ children, color }: { children: ReactNode; color?: string }) {
  return (
    <Text style={[styles.h2, color ? { color } : null]} accessibilityRole="header">
      {children}
    </Text>
  );
}
export function Body({ children, color, center }: { children: ReactNode; color?: string; center?: boolean }) {
  return <Text style={[styles.body, color ? { color } : null, center ? { textAlign: 'center' } : null]}>{children}</Text>;
}
export function Muted({ children, center }: { children: ReactNode; center?: boolean }) {
  return <Text style={[styles.muted, center ? { textAlign: 'center' } : null]}>{children}</Text>;
}

// ── Actions ─────────────────────────────────────────────────────────────────────────────────────────────────────

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'navy' | 'light';
export function Button({
  title,
  onPress,
  variant = 'primary',
  disabled,
  loading,
  accessibilityHint,
  style,
  icon: IconCmp,
  iconEnd,
  size = 'lg',
}: {
  title: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  loading?: boolean;
  accessibilityHint?: string;
  style?: StyleProp<ViewStyle>;
  icon?: Icon;
  /** Put the icon after the label (forward actions: Next, Sign in, Continue). */
  iconEnd?: boolean;
  size?: 'lg' | 'md';
}) {
  const v = buttonVariants[variant];
  const glyph = IconCmp ? <IconCmp size={size === 'md' ? 18 : 20} color={v.fg} strokeWidth={2.2} /> : null;
  const off = disabled || loading;
  return (
    <PressableScale
      onPress={onPress}
      disabled={off}
      feedback={off ? 'none' : 'tap'}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: !!off, busy: !!loading }}
      style={[styles.button, size === 'md' && styles.buttonMd, { backgroundColor: v.bg, borderColor: v.border }, off && !loading && { opacity: 0.45 }, style]}
      pressedStyle={{ backgroundColor: v.pressed, borderColor: v.pressed }}
    >
      {loading ? (
        <ActivityIndicator color={v.fg} />
      ) : (
        <View style={styles.buttonInner}>
          {!iconEnd ? glyph : null}
          <Text style={[styles.buttonText, { color: v.fg }]} numberOfLines={1}>
            {title}
          </Text>
          {iconEnd ? glyph : null}
        </View>
      )}
    </PressableScale>
  );
}
const buttonVariants: Record<ButtonVariant, { bg: string; fg: string; border: string; pressed: string }> = {
  primary: { bg: colors.orange, fg: colors.white, border: colors.orange, pressed: colors.orangeDark },
  navy: { bg: colors.navy, fg: colors.white, border: colors.navy, pressed: colors.navyDark },
  secondary: { bg: colors.navySoft, fg: colors.navy, border: colors.navySoft, pressed: '#D6E4EE' },
  ghost: { bg: 'transparent', fg: colors.navy, border: 'transparent', pressed: colors.navyMist },
  danger: { bg: colors.dangerSoft, fg: colors.danger, border: colors.dangerSoft, pressed: '#F9D9D5' },
  light: { bg: 'rgba(255,255,255,0.12)', fg: colors.white, border: 'rgba(255,255,255,0.22)', pressed: 'rgba(255,255,255,0.2)' },
};

/** A round icon-only button (header actions, small controls). */
export function IconButton({ icon: IconCmp, label, onPress, tone = 'plain', size = 44 }: { icon: Icon; label: string; onPress: () => void; tone?: 'plain' | 'soft' | 'onDark'; size?: number }) {
  const bg = tone === 'soft' ? colors.navySoft : tone === 'onDark' ? 'rgba(255,255,255,0.12)' : 'transparent';
  const fg = tone === 'onDark' ? colors.white : colors.navy;
  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={label} hitSlop={8} scaleTo={0.9} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}>
      <IconCmp size={22} color={fg} strokeWidth={2} />
    </PressableScale>
  );
}

// ── Status ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A status pill: coloured dot and label. */
export function Badge({ label, tone = 'neutral' }: { label: string; tone?: Tone }) {
  const t = toneColors[tone];
  return (
    <View style={[styles.badge, { backgroundColor: t.bg }]} accessibilityLabel={label}>
      <View style={[styles.badgeDot, { backgroundColor: t.dot }]} />
      <Text style={[styles.badgeText, { color: t.fg }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
}

export function DemoBadge({ show }: { show: boolean | null | undefined }) {
  if (!show) return null;
  return (
    <View style={styles.demo} accessibilityLabel="Demo data">
      <Text style={styles.demoText}>DEMO</Text>
    </View>
  );
}

const toneIcon: Record<Tone, Icon> = { info: Info, warning: AlertTriangle, success: CheckCircle2, danger: AlertCircle, neutral: Info };

/** An inline notice: icon, title, optional message and action. Tinted, borderless, never shouts. */
export function Banner({ tone, title, message, onPress, actionLabel }: { tone: Tone; title: string; message?: string; onPress?: () => void; actionLabel?: string }) {
  const t = toneColors[tone];
  const I = toneIcon[tone];
  const content = (
    <View accessible={!onPress} accessibilityLiveRegion="polite" style={[styles.banner, { backgroundColor: t.bg }]}>
      <View style={styles.bannerIcon}>
        <I size={18} color={t.fg} strokeWidth={2.2} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[styles.bannerTitle, { color: t.fg }]}>{title}</Text>
        {message ? <Text style={styles.bannerMsg}>{message}</Text> : null}
      </View>
      {onPress && actionLabel ? (
        <View style={styles.bannerAction}>
          <Text style={[styles.bannerActionText, { color: t.fg }]}>{actionLabel}</Text>
          <ChevronRight size={16} color={t.fg} strokeWidth={2.4} />
        </View>
      ) : null}
    </View>
  );
  if (!onPress) return content;
  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={`${title}. ${actionLabel ?? ''}`} scaleTo={0.985}>
      {content}
    </PressableScale>
  );
}

// ── Data ────────────────────────────────────────────────────────────────────────────────────────────────────────

export function Row({ label, value, strong }: { label: string; value: ReactNode; strong?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      {typeof value === 'string' || typeof value === 'number' ? (
        <Text style={[styles.rowValue, strong && { fontFamily: family.bold }]} selectable>
          {value}
        </Text>
      ) : (
        value
      )}
    </View>
  );
}

/** A tappable list row: icon tile, title, subtitle, and a trailing value or badge with a chevron. */
export function ListItem({
  icon: IconCmp,
  iconTone = 'neutral',
  title,
  subtitle,
  trailing,
  onPress,
  accessibilityLabel,
  last,
}: {
  icon?: Icon;
  iconTone?: Tone | 'brand';
  title: string;
  subtitle?: string;
  trailing?: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  last?: boolean;
}) {
  const tile = iconTone === 'brand' ? { bg: colors.navySoft, fg: colors.navy } : { bg: toneColors[iconTone].bg, fg: iconTone === 'neutral' ? colors.navy : toneColors[iconTone].fg };
  const inner = (
    <View style={[styles.listItem, !last && styles.listItemDivider]}>
      {IconCmp ? (
        <View style={[styles.listIcon, { backgroundColor: tile.bg }]}>
          <IconCmp size={20} color={tile.fg} strokeWidth={2} />
        </View>
      ) : null}
      <View style={{ flex: 1, gap: 1 }}>
        <Text style={styles.listTitle} numberOfLines={2}>
          {title}
        </Text>
        {subtitle ? (
          <Text style={styles.listSubtitle} numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {typeof trailing === 'string' ? <Text style={styles.listTrailing}>{trailing}</Text> : trailing}
      {onPress ? <ChevronRight size={18} color={colors.textFaint} strokeWidth={2.2} /> : null}
    </View>
  );
  if (!onPress) return inner;
  return (
    <Pressable
      onPress={() => {
        haptic.select();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? (subtitle ? `${title}, ${subtitle}` : title)}
      android_ripple={{ color: colors.navySoft }}
      style={({ pressed }) => pressed && Platform.OS === 'ios' && { backgroundColor: colors.navyMist }}
    >
      {inner}
    </Pressable>
  );
}

/** A grouped list on one surface: rows separated by hairlines rather than boxed one by one. */
export function List({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.list, elevation.rest, style]}>{children}</View>;
}

/** A large number with its caption (amounts, minutes, distances). */
export function Stat({ value, caption, color = colors.navy, size = 'md' }: { value: string; caption: string; color?: string; size?: 'md' | 'lg' }) {
  return (
    <View accessible accessibilityLabel={`${caption}: ${value}`} style={{ gap: 2 }}>
      <Text style={[size === 'lg' ? type.numeral : type.numeralSm, { color, fontVariant: ['tabular-nums'] }]}>{value}</Text>
      <Text style={styles.statCaption}>{caption}</Text>
    </View>
  );
}

// ── Forms ───────────────────────────────────────────────────────────────────────────────────────────────────────

export function Field({ label, error, icon: IconCmp, hint, ...props }: TextInputProps & { label: string; error?: string | null; icon?: Icon; hint?: string }) {
  const [focused, setFocused] = useState(false);
  const [reveal, setReveal] = useState(false);
  const secret = !!props.secureTextEntry;
  const borderColor = error ? colors.danger : focused ? colors.navy : colors.border;
  return (
    <View style={{ marginBottom: space.md }}>
      <Text style={styles.label}>{label}</Text>
      <View style={[styles.inputWrap, { borderColor, borderWidth: focused || error ? 1.5 : 1 }, props.multiline && { alignItems: 'flex-start' }]}>
        {IconCmp ? <IconCmp size={18} color={focused ? colors.navy : colors.textFaint} strokeWidth={2} style={props.multiline ? { marginTop: 16 } : undefined} /> : null}
        <TextInput
          placeholderTextColor={colors.textFaint}
          accessibilityLabel={label}
          {...props}
          secureTextEntry={secret && !reveal}
          onFocus={(e) => {
            setFocused(true);
            props.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            props.onBlur?.(e);
          }}
          style={[styles.input, props.multiline ? { minHeight: 104, textAlignVertical: 'top', paddingTop: 14, paddingBottom: 14 } : null, props.style]}
        />
        {secret ? (
          <Pressable
            onPress={() => {
              haptic.select();
              setReveal((r) => !r);
            }}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel={reveal ? 'Hide password' : 'Show password'}
          >
            {reveal ? <EyeOff size={20} color={colors.textMuted} /> : <Eye size={20} color={colors.textMuted} />}
          </Pressable>
        ) : null}
      </View>
      {error ? (
        <View style={styles.fieldErrorRow} accessibilityLiveRegion="polite">
          <AlertCircle size={14} color={colors.danger} strokeWidth={2.4} />
          <Text style={styles.fieldError}>{error}</Text>
        </View>
      ) : hint ? (
        <Text style={styles.fieldHint}>{hint}</Text>
      ) : null}
    </View>
  );
}

// ── Feedback states ─────────────────────────────────────────────────────────────────────────────────────────────

/** Full-screen loading: the brand symbol breathing above a quiet label, with content-shaped placeholders below. */
export function Loading({ label = 'Loading…' }: { label?: string }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 1, duration: 900, easing: ease, useNativeDriver: true }),
        Animated.timing(v, { toValue: 0, duration: 900, easing: ease, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [v]);
  return (
    <View style={[styles.center, { backgroundColor: colors.bg }]} accessible accessibilityRole="progressbar" accessibilityLabel={label}>
      <Animated.View style={{ opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] }), transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1] }) }] }}>
        <Symbol size={52} />
      </Animated.View>
      <Text style={styles.loadingLabel}>{label}</Text>
      <View style={{ width: '100%', gap: space.sm, marginTop: space.xl, paddingHorizontal: space.lg }}>
        <Skeleton height={72} r={radius.lg} />
        <Skeleton height={14} width="60%" />
        <Skeleton height={14} width="40%" />
      </View>
    </View>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <FadeIn>
      <View style={styles.stateBox} accessibilityLiveRegion="polite">
        <View style={[styles.stateIcon, { backgroundColor: colors.dangerSoft }]}>
          <AlertCircle size={28} color={colors.danger} strokeWidth={2} />
        </View>
        <Text style={styles.stateTitle}>Could not load</Text>
        <Text style={styles.stateMsg}>{message}</Text>
        {onRetry ? <Button title="Try again" variant="secondary" icon={RefreshCw} onPress={onRetry} style={{ alignSelf: 'stretch', marginTop: space.sm }} /> : null}
      </View>
    </FadeIn>
  );
}

/** Nothing here yet: an icon, one line of title, one of explanation, an optional action. */
export function EmptyState({ icon: IconCmp, title, message, action, onAction }: { icon: Icon; title: string; message?: string; action?: string; onAction?: () => void }) {
  return (
    <FadeIn>
      <View style={styles.stateBox}>
        <View style={[styles.stateIcon, { backgroundColor: colors.navySoft }]}>
          <IconCmp size={28} color={colors.navy} strokeWidth={1.8} />
        </View>
        <Text style={styles.stateTitle}>{title}</Text>
        {message ? <Text style={styles.stateMsg}>{message}</Text> : null}
        {action && onAction ? <Button title={action} variant="secondary" size="md" onPress={onAction} style={{ marginTop: space.sm }} /> : null}
      </View>
    </FadeIn>
  );
}

// ── Sheets ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A bottom sheet with a grab handle, scrim fade and slide-up. */
export function Sheet({ visible, onClose, children }: { visible: boolean; onClose: () => void; children: ReactNode }) {
  const v = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(visible);
  useEffect(() => {
    if (visible) setMounted(true);
    Animated.timing(v, { toValue: visible ? 1 : 0, duration: visible ? motion.enter : motion.quick, easing: ease, useNativeDriver: true }).start(({ finished }) => {
      if (finished && !visible) setMounted(false);
    });
  }, [visible, v]);
  if (!mounted) return null;
  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim, opacity: v }]}>
          <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
        </Animated.View>
        <Animated.View style={[styles.sheet, elevation.float, { transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [420, 0] }) }] }]}>
          <View style={styles.sheetHandle} />
          {children}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** Sheet asking for a free-text reason (manual review, dispute, technical issue). */
export function ReasonModal({
  visible,
  title,
  description,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  visible: boolean;
  title: string;
  description: string;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: (reason: string) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setText('');
    setError(null);
    onCancel();
  };
  const submit = async () => {
    if (text.trim().length < 3) {
      haptic.error();
      setError('Please describe the reason (at least 3 characters).');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(text.trim());
      haptic.success();
      setText('');
    } catch (e) {
      haptic.error();
      setError(e instanceof Error ? e.message : 'Could not send. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet visible={visible} onClose={busy ? () => undefined : close}>
      <H2>{title}</H2>
      <Muted>{description}</Muted>
      <Gap />
      <Field label="Reason" value={text} onChangeText={setText} multiline maxLength={2000} error={error} placeholder="Describe what happened" />
      <Button title={submitLabel} onPress={submit} loading={busy} />
      <Button title="Cancel" variant="ghost" onPress={close} disabled={busy} />
    </Sheet>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: GUTTER, paddingTop: space.lg, paddingBottom: space.xxxl, gap: space.lg },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.hairline, padding: space.lg + 2, gap: space.sm },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.sm, marginBottom: -space.xs },
  overline: { ...type.overline, color: colors.textMuted },
  sectionAction: { ...type.smallStrong, color: colors.orange },
  h1: { ...type.title1, color: colors.navy },
  h2: { ...type.title2, color: colors.navy },
  body: { ...type.body, color: colors.text },
  muted: { ...type.small, color: colors.textMuted },
  button: { minHeight: TOUCH + 4, borderRadius: radius.md, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.xl },
  buttonMd: { minHeight: TOUCH - 4, paddingHorizontal: space.lg },
  buttonInner: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  buttonText: { ...type.button },
  badge: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: radius.pill, paddingLeft: 8, paddingRight: 10, paddingVertical: 4 },
  badgeDot: { width: 7, height: 7, borderRadius: 4 },
  badgeText: { ...type.caption },
  demo: { alignSelf: 'flex-start', backgroundColor: '#6D28D9', borderRadius: radius.xs, paddingHorizontal: 6, paddingVertical: 2 },
  demoText: { fontFamily: family.extrabold, color: colors.white, fontSize: 10, letterSpacing: 1.2 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: space.md, borderRadius: radius.md, paddingVertical: space.md, paddingHorizontal: space.md },
  bannerIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.white },
  bannerTitle: { ...type.smallStrong },
  bannerMsg: { ...type.small, color: colors.text },
  bannerAction: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  bannerActionText: { ...type.smallStrong },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 7, gap: space.md },
  rowLabel: { ...type.small, color: colors.textMuted, flexShrink: 0 },
  rowValue: { ...type.body, color: colors.text, flexShrink: 1, textAlign: 'right', fontVariant: ['tabular-nums'] },
  list: { backgroundColor: colors.surface, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.hairline, overflow: 'hidden' },
  listItem: { flexDirection: 'row', alignItems: 'center', gap: space.md, minHeight: 64, paddingHorizontal: space.lg, paddingVertical: space.md },
  listItemDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  listIcon: { width: 40, height: 40, borderRadius: radius.sm + 2, alignItems: 'center', justifyContent: 'center' },
  listTitle: { ...type.bodyStrong, color: colors.text },
  listSubtitle: { ...type.small, color: colors.textMuted },
  listTrailing: { ...type.smallStrong, color: colors.textMuted },
  statCaption: { ...type.small, color: colors.textMuted },
  label: { ...type.smallStrong, color: colors.text, marginBottom: 6 },
  inputWrap: { flexDirection: 'row', alignItems: 'center', gap: space.sm, minHeight: TOUCH + 2, borderRadius: radius.md, backgroundColor: colors.white, paddingHorizontal: space.md },
  input: { flex: 1, minHeight: TOUCH, fontFamily: family.medium, fontSize: 16, color: colors.text, paddingVertical: 0 },
  fieldErrorRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  fieldError: { ...type.small, color: colors.danger, flex: 1 },
  fieldHint: { ...type.small, color: colors.textMuted, marginTop: 6 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space.md, padding: space.xl },
  loadingLabel: { ...type.smallStrong, color: colors.textMuted },
  stateBox: { alignItems: 'center', gap: space.sm, paddingVertical: space.xl, paddingHorizontal: space.lg },
  stateIcon: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', marginBottom: space.xs },
  stateTitle: { ...type.title3, color: colors.navy, textAlign: 'center' },
  stateMsg: { ...type.body, color: colors.textMuted, textAlign: 'center' },
  sheet: { backgroundColor: colors.white, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingHorizontal: space.xl, paddingTop: space.md, paddingBottom: space.xxl, gap: space.sm },
  sheetHandle: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border, marginBottom: space.md },
  // kept for screens that referenced them
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: colors.scrim },
  modalSheet: { backgroundColor: colors.white, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, padding: space.xl, gap: space.sm },
});
