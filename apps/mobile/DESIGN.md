# TimeSync app — design system

The employee app's visual language. Code lives in `src/lib/theme.ts` (tokens), `src/components/ui.tsx`
(components), `src/components/motion.tsx` (motion), `src/lib/feedback.ts` (haptics), `src/lib/dialog.tsx` (dialogs).
New screens are built only from these.

## Principles

1. **Typography and whitespace first.** A screen is a column of clear text on the canvas; surfaces are added only to
   group things that belong together. Never box every item; group rows on one surface with hairlines (`List`).
2. **Colour means something.** Navy for structure and text, Action Orange for the one primary action on a screen,
   state colours (success, warning, danger, info) only for state. No decorative gradients, glows or circles.
3. **Numbers are the point.** Times, hours, amounts and distances are set large in ExtraBold with tabular figures.
4. **Motion is feedback.** Things press in (`PressableScale`), rise into place once (`FadeIn`), and confirm with a
   haptic. Nothing loops except live indicators and loading placeholders. Reduced motion turns entrances off.
5. **Never claim more than the server knows.** Pending, saved-offline and not-counted states have their own look
   (amber, clock) and never borrow the success look.

## Brand

| Token | Value | Use |
|---|---|---|
| `navy` | `#083E5A` | Headings, structure, hero backgrounds |
| `orange` (Action Orange) | `#BA5700` | Primary buttons, small orange text (4.7:1 with white) |
| `signal` (Signal Orange) | `#E36C00` | Icons, rings, bars, large numerals only (never small text) |
| `bg` (Canvas) | `#F4F7FA` | Page background |
| `onNavyMuted` | `#B9CBD7` | Secondary text on navy (7.4:1) |

The logo and symbol are drawn from the official SVGs (`components/brand.tsx`); never use a PNG of the logo in the
app. Typeface: **Plus Jakarta Sans** (the wordmark's font), embedded with expo-font. Always import `Text` from
`components/text` (it maps `fontWeight` to the right font file; Android ignores `fontWeight` for custom fonts).

## Type ramp (`type` in theme.ts)

`display` 34/40 · `title1` 26/32 · `title2` 20/26 · `title3` 17/23 · `body` 15/22 · `small` 13/18 ·
`caption` 12/16 · `overline` 11/14 caps · `numeral` 44/48 · `numeralSm` 28/32 · `button` 16/20.

## Space, shape, depth

Spacing on a 4-point scale (`space.xs`…`xxxl`), screen gutter `GUTTER` 20. Radii: `sm` 10, `md` 14 (inputs,
buttons), `lg` 20 (surfaces), `xl` 28 (sheets, dialogs). Two elevations only: `rest` (surfaces) and `float` (tab
bar, sheets, dialogs). Touch targets at least 52 dp (`TOUCH`).

## Components

| Component | For |
|---|---|
| `Screen` | Every page: canvas, gutter, pull-to-refresh, status-bar icons (`statusBar="light"` under a dark header) |
| `PageHeader` / `TabBar` | Tab pages' large title; the floating tab bar with its sliding indicator |
| `Button` | `primary` (one per screen), `secondary`, `ghost`, `danger`, `navy`, `light` (on navy); `icon`, `iconEnd` for forward actions |
| `SectionHeader` | Overline that introduces a group instead of another box |
| `List` + `ListItem` | Grouped rows: icon tile, title, subtitle, trailing value or badge, chevron when tappable |
| `Card` | A single surface; `tone` makes it a soft state panel |
| `Banner` | Inline notice with an icon, optional action |
| `Badge` | Status pill with a dot |
| `Field` | Label, optional icon, focus ring, inline error or hint, show/hide for passwords |
| `Stat`, `Row` | A big number with caption; a label/value line |
| `Loading`, `Skeleton`, `EmptyState`, `ErrorState` | Every loading, empty and failed state |
| `Sheet`, `ReasonModal`, `Dialog.alert` | Bottom sheets; branded replacement for `Alert.alert` (same arguments) |
| `ShiftDial`, `SuccessMark` | The shift progress ring; the animated done / waiting / stopped mark |

## Motion (`motion` in theme.ts)

Press 110 ms · quick 180 ms · enter 320 ms (stagger 55 ms) · slow 520 ms · brand intro 900 ms. Easing: quick out,
soft landing (`ease`). Only `transform` and `opacity` on the native driver, so animations hold 60 fps while the
JavaScript thread is busy.

## Haptics (`haptic` in lib/feedback.ts)

`tap` on presses, `select` on tab and filter changes and pull-to-refresh, `success` / `warning` / `error` when an
action completes, is refused, or fails. Never on scroll or decoration.
