import Image from 'next/image';
import type { Lang } from '@/lib/i18n';
import { photos, type PhotoKey } from '@/lib/photos';

/**
 * A photograph that fills its frame. The caller sets the frame: its position (relative/absolute), size and ratio. Uncovers on entering the
 * viewport; `parallax` adds a slow drift where scroll-driven animations exist. An empty slot is a navy panel.
 */
export function Photo({ k, lang, sizes, className = '', parallax = false, eager = false, tone = 'none' }: { k: PhotoKey; lang: Lang; sizes: string; className?: string; parallax?: boolean; eager?: boolean; tone?: 'none' | 'left' | 'bottom' | 'full' }) {
  const p = photos[k];
  const shade =
    tone === 'left'
      ? 'bg-gradient-to-r from-navy-950/90 via-navy-950/55 to-navy-950/0'
      : tone === 'bottom'
        ? 'bg-gradient-to-t from-navy-950/80 via-navy-950/20 to-transparent'
        : tone === 'full'
          ? 'bg-navy-950/45'
          : '';
  return (
    <div className={`overflow-hidden bg-navy-900 ${className}`}>
      <div className="reveal-img absolute inset-0">
        {p.src ? (
          <Image
            src={p.src}
            alt={p.alt[lang]}
            fill
            sizes={sizes}
            loading={eager ? 'eager' : 'lazy'}
            className={`object-cover ${parallax ? 'parallax' : ''}`}
            style={{ objectPosition: p.focus ?? 'center' }}
          />
        ) : (
          <div role="img" aria-label={p.alt[lang]} className="grain absolute inset-0 bg-[radial-gradient(120%_90%_at_70%_20%,#14618a_0%,#083e5a_45%,#04212f_100%)]" />
        )}
      </div>
      {shade && <div className={`pointer-events-none absolute inset-0 ${shade}`} aria-hidden />}
    </div>
  );
}
