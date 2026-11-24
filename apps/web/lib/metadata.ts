import type { Metadata, Viewport } from 'next';
import { copy, type Lang } from './i18n';
import { site } from './site';

// Icons (app/favicon.ico, app/icon.svg, app/apple-icon.png) and the Open Graph images
// (app/(en)/opengraph-image.png, app/(hi)/hi/opengraph-image.png) are file conventions; Next.js adds their tags.
export function pageMetadata(lang: Lang): Metadata {
  const t = copy[lang].meta;
  return {
    metadataBase: new URL(site.url),
    title: t.title,
    description: t.description,
    applicationName: 'TimeSync',
    alternates: { canonical: lang === 'en' ? '/' : '/hi', languages: { en: '/', hi: '/hi' } },
    openGraph: { title: t.title, description: t.description, siteName: 'TimeSync', locale: lang === 'en' ? 'en_IN' : 'hi_IN', type: 'website', url: lang === 'en' ? '/' : '/hi' },
    twitter: { card: 'summary_large_image', title: t.title, description: t.description },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#f4f7fa',
};
