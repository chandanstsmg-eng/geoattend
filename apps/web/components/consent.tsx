'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { analytics } from '@/lib/analytics';

// Cookie and analytics consent.
//
// The site itself sets no cookies. The only optional thing is visit counting (Vercel Web Analytics: no cookies,
// no personal data, served from this site's own address so the strict CSP stays as it is). It loads only after
// the visitor says yes. The choice is kept in this browser (localStorage) and can be changed from the footer.

const KEY = 'timesync-consent';
const OPEN = 'timesync:consent-open';
type Choice = 'granted' | 'denied';

function readChoice(): Choice | null {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === 'granted' || v === 'denied' ? v : null;
  } catch {
    return null;
  }
}

function saveChoice(v: Choice) {
  try {
    window.localStorage.setItem(KEY, v);
  } catch {
    /* Private window or blocked storage: the choice lasts for this page only. */
  }
}

let loaded = false;
function loadAnalytics() {
  if (loaded || analytics !== 'vercel') return;
  loaded = true;
  // Local development has no /_vercel endpoint: nothing is loaded there.
  if (process.env.NODE_ENV !== 'production') return;
  const w = window as unknown as { va?: (...a: unknown[]) => void; vaq?: unknown[] };
  w.va = w.va || ((...a: unknown[]) => (w.vaq = w.vaq || []).push(a));
  const s = document.createElement('script');
  s.src = '/_vercel/insights/script.js';
  s.defer = true;
  document.head.appendChild(s);
}

const text = {
  en: {
    title: 'Cookies and analytics',
    body: 'This site uses no advertising or tracking cookies. With your permission we count visits anonymously, without cookies, to see which pages help people.',
    more: 'Privacy policy',
    allow: 'Allow visit counting',
    deny: 'No thanks',
  },
  hi: {
    title: 'कुकी और एनालिटिक्स',
    body: 'यह साइट विज्ञापन या ट्रैकिंग कुकी इस्तेमाल नहीं करती। आपकी अनुमति हो तो हम बिना कुकी के, गुमनाम रूप से विज़िट गिनते हैं, ताकि पता चले कौन-से पेज काम आते हैं।',
    more: 'प्राइवेसी पॉलिसी',
    allow: 'विज़िट गिनने दें',
    deny: 'नहीं, धन्यवाद',
  },
};

export function ConsentBanner() {
  const [open, setOpen] = useState(false);
  const [lang, setLang] = useState<'en' | 'hi'>('en');

  useEffect(() => {
    if (analytics === 'off') return;
    setLang(document.documentElement.lang === 'hi' ? 'hi' : 'en');
    const c = readChoice();
    if (c === 'granted') loadAnalytics();
    if (!c) setOpen(true);
    const reopen = () => setOpen(true);
    window.addEventListener(OPEN, reopen);
    return () => window.removeEventListener(OPEN, reopen);
  }, []);

  const choose = useCallback((v: Choice) => {
    const before = readChoice();
    saveChoice(v);
    setOpen(false);
    if (v === 'granted') loadAnalytics();
    // A loaded script cannot be unloaded: reload so a "no" takes effect at once.
    else if (before === 'granted' && loaded) window.location.reload();
  }, []);

  if (!open) return null;
  const t = text[lang];
  return (
    <section
      role="dialog"
      aria-modal="false"
      aria-labelledby="consent-title"
      className="fixed inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-50 mx-auto max-w-xl rounded-2xl bg-white p-5 text-navy-900 shadow-[0_24px_60px_-20px_rgb(6_44_64/0.45)] ring-1 ring-navy-900/10 sm:p-6"
    >
      <h2 id="consent-title" className="font-display text-base font-semibold">
        {t.title}
      </h2>
      <p className="mt-1.5 text-sm leading-relaxed text-navy-900/75">
        {t.body}{' '}
        <Link href="/privacy#cookies" className="font-semibold text-navy-900 underline underline-offset-2">
          {t.more}
        </Link>
      </p>
      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        <button type="button" onClick={() => choose('granted')} className="min-h-11 rounded-full bg-navy-850 px-5 text-sm font-semibold text-white hover:bg-navy-900">
          {t.allow}
        </button>
        <button type="button" onClick={() => choose('denied')} className="min-h-11 rounded-full px-5 text-sm font-semibold text-navy-900 ring-1 ring-inset ring-navy-900/20 hover:bg-canvas">
          {t.deny}
        </button>
      </div>
    </section>
  );
}

/** Footer link that reopens the panel. Hidden when analytics is switched off (there is then nothing to choose). */
export function CookieSettingsButton({ className, children }: { className?: string; children: React.ReactNode }) {
  if (analytics === 'off') return null;
  return (
    <button type="button" className={className} onClick={() => window.dispatchEvent(new Event(OPEN))}>
      {children}
    </button>
  );
}
