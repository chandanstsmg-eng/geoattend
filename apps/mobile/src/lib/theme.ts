/**
 * TimeSync design system: tokens. The brand (brand/README.md) is kept exactly: TimeSync Navy #083E5A, Signal
 * Orange #E36C00 for graphics and large type only, Action Orange #BA5700 behind white text (4.7:1), the wordmark's
 * typeface Plus Jakarta Sans for every line of text.
 *
 * The look: calm, editorial, few boxes. Screens are typography and whitespace on a cool canvas; surfaces are white
 * with a hairline, and colour is used for meaning (state, action), not decoration.
 */
import { Platform, type TextStyle } from 'react-native';

export const colors = {
  // Brand
  navy: '#083E5A',
  navyDeep: '#04212F',
  navyDark: '#062F45',
  navyInk: '#0B2A3B', // body text on light surfaces: navy-tinted near-black
  navySoft: '#E8F0F5',
  navyMist: '#F2F6F9',
  orange: '#BA5700', // Action Orange: buttons, small orange text
  orangeDark: '#994700',
  signal: '#E36C00', // Signal Orange: icons, rings, large numerals only
  orangeSoft: '#FFF3E6',
  // Neutrals
  white: '#FFFFFF',
  bg: '#F4F7FA', // brand Canvas
  surface: '#FFFFFF',
  border: '#DCE3EA',
  hairline: '#E8EDF2',
  text: '#0B2A3B',
  textMuted: '#55697A',
  textFaint: '#6E7F8E', // 4.6:1 on white
  onNavy: '#FFFFFF',
  onNavyMuted: '#B9CBD7', // 7.4:1 on navy
  onNavyFaint: '#8FA9BA', // 4.6:1 on navy
  // States
  success: '#147A43',
  successSoft: '#E6F5EC',
  warning: '#A35200',
  warningSoft: '#FFF4E2',
  danger: '#B42318',
  dangerSoft: '#FDECEA',
  info: '#1C5FA8',
  infoSoft: '#E8F1FB',
  scrim: 'rgba(4,33,47,0.55)',
};

export type Tone = 'info' | 'warning' | 'success' | 'danger' | 'neutral';

export const toneColors: Record<Tone, { fg: string; bg: string; border: string; dot: string }> = {
  info: { fg: colors.info, bg: colors.infoSoft, border: '#C8DCF2', dot: '#2E7BD1' },
  warning: { fg: colors.warning, bg: colors.warningSoft, border: '#F5D9AE', dot: colors.signal },
  success: { fg: colors.success, bg: colors.successSoft, border: '#BFE3CD', dot: '#1F9D57' },
  danger: { fg: colors.danger, bg: colors.dangerSoft, border: '#F4C4BE', dot: '#D93025' },
  neutral: { fg: colors.textMuted, bg: colors.navyMist, border: colors.border, dot: colors.textFaint },
};

/** 4-point spacing scale. */
export const space = { xxs: 2, xs: 4, sm: 8, md: 12, lg: 16, xl: 24, xxl: 32, xxxl: 48 };
/** Screen gutter: every screen's left/right margin. */
export const GUTTER = 20;
export const radius = { xs: 6, sm: 10, md: 14, lg: 20, xl: 28, pill: 999 };
/** Minimum touch target: above the Android guideline of 48dp, for gloved and hurried hands. */
export const TOUCH = 52;

// ── Type ────────────────────────────────────────────────────────────────────────────────────────────────────────
// Embedded with expo-font at build time (app.config.ts). On Android the family is the file name; iOS uses the
// PostScript name, which expo-font maps to the same names.
export const family = {
  regular: 'PlusJakartaSans_400Regular',
  medium: 'PlusJakartaSans_500Medium',
  semibold: 'PlusJakartaSans_600SemiBold',
  bold: 'PlusJakartaSans_700Bold',
  extrabold: 'PlusJakartaSans_800ExtraBold',
};

/** Legacy size scale, kept for screens that set a size directly. */
export const font = { xs: 12, sm: 13, md: 15, lg: 17, xl: 20, xxl: 26 };

const t = (fontFamily: string, fontSize: number, lineHeight: number, letterSpacing = 0): TextStyle => ({ fontFamily, fontSize, lineHeight, letterSpacing });
/** Type ramp. Display and numerals are tight; body is open for reading on the move. */
export const type = {
  display: t(family.extrabold, 34, 40, -0.8),
  title1: t(family.extrabold, 26, 32, -0.5),
  title2: t(family.bold, 20, 26, -0.3),
  title3: t(family.bold, 17, 23, -0.2),
  body: t(family.medium, 15, 22),
  bodyStrong: t(family.bold, 15, 22),
  small: t(family.medium, 13, 18),
  smallStrong: t(family.bold, 13, 18),
  caption: t(family.semibold, 12, 16, 0.2),
  overline: t(family.bold, 11, 14, 1.1),
  numeral: t(family.extrabold, 44, 48, -1.5),
  numeralSm: t(family.extrabold, 28, 32, -0.8),
  button: t(family.bold, 16, 20, 0.1),
};
/** Fixed-width digits for clocks and amounts, so numbers do not jitter as they change. */
export const tabular: TextStyle = { fontVariant: ['tabular-nums'] };

// ── Depth ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** Two quiet elevations only: resting surfaces and floating ones (sheets, the tab bar). */
export const elevation = {
  rest: Platform.select({
    android: { elevation: 1 },
    default: { shadowColor: '#04212F', shadowOpacity: 0.06, shadowRadius: 8, shadowOffset: { width: 0, height: 2 } },
  }),
  float: Platform.select({
    android: { elevation: 8 },
    default: { shadowColor: '#04212F', shadowOpacity: 0.12, shadowRadius: 24, shadowOffset: { width: 0, height: 8 } },
  }),
};

// ── Motion ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** Durations in ms. Short for feedback, medium for entering content, long only for the brand intro. */
export const motion = { press: 110, quick: 180, enter: 320, slow: 520, intro: 900, stagger: 55 };
