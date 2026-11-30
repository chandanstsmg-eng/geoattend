import Link from 'next/link';
import { CookieSettingsButton } from './consent';

// Legal links shown in every footer. Labels follow the page language; the legal pages themselves are in English.
const labels = {
  en: { privacy: 'Privacy policy', terms: 'Terms and conditions', cookies: 'Cookie settings' },
  hi: { privacy: 'प्राइवेसी पॉलिसी', terms: 'नियम और शर्तें', cookies: 'कुकी सेटिंग' },
};

export function SiteFooterLinks({ lang = 'en' }: { lang?: 'en' | 'hi' }) {
  const t = labels[lang];
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-2">
      <li>
        <Link href="/privacy" className="hover:text-white">
          {t.privacy}
        </Link>
      </li>
      <li>
        <Link href="/terms" className="hover:text-white">
          {t.terms}
        </Link>
      </li>
      <li>
        <CookieSettingsButton className="hover:text-white">{t.cookies}</CookieSettingsButton>
      </li>
    </ul>
  );
}
