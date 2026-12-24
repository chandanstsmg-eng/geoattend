/**
 * The iamin365 logo and symbol, drawn from the official vector artwork (brand-svg.ts), so they are crisp at any
 * size on any screen density. Proportions are fixed by the artwork's viewBox: pass a width (logo) or a size (symbol),
 * never both dimensions.
 */
import { View } from 'react-native';
import { SvgXml } from 'react-native-svg';
import { LOGO_ASPECT, LOGO_COLOR, LOGO_WHITE, SYMBOL, SYMBOL_WHITE } from './brand-svg';

/** Horizontal logo (symbol + wordmark), 242:64. `onDark` uses the white version. */
export function Logo({ width = 200, onDark = false }: { width?: number; onDark?: boolean }) {
  return (
    <View accessible focusable={false} accessibilityRole="image" accessibilityLabel="iamin365">
      <SvgXml xml={onDark ? LOGO_WHITE : LOGO_COLOR} width={width} height={width / LOGO_ASPECT} />
    </View>
  );
}

/** The symbol alone (pin with a clock face), square. */
export function Symbol({ size = 48, onDark = false }: { size?: number; onDark?: boolean }) {
  return (
    <View accessible focusable={false} accessibilityRole="image" accessibilityLabel="iamin365">
      <SvgXml xml={onDark ? SYMBOL_WHITE : SYMBOL} width={size} height={size} />
    </View>
  );
}
