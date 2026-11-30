import type { MetadataRoute } from 'next';
import { site } from '@/lib/site';

// Every public page. The legal pages are in English only, so they carry no language alternates.
export default function sitemap(): MetadataRoute.Sitemap {
  const languages = { en: site.url + '/', hi: site.url + '/hi' };
  return [
    { url: site.url + '/', changeFrequency: 'monthly', priority: 1, alternates: { languages } },
    { url: site.url + '/hi', changeFrequency: 'monthly', priority: 0.9, alternates: { languages } },
    { url: site.url + '/privacy', changeFrequency: 'yearly', priority: 0.3 },
    { url: site.url + '/terms', changeFrequency: 'yearly', priority: 0.3 },
  ];
}
