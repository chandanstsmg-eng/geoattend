import './globals.css';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { inter, manrope, notoDeva } from '@/lib/fonts';
import { Logo } from '@/components/logo';

// The 404 page for every unmatched address (the site has two root layouts, so it cannot come from one of them).
// Next.js sends it with status 404 and noindex. Both languages on one page: the address does not say which one was meant.

export const metadata: Metadata = {
  title: 'Page not found — iamin365',
  description: 'This page does not exist. Go to the iamin365 home page.',
  robots: { index: false },
};

export default function GlobalNotFound() {
  return (
    <html lang="en" className={`${manrope.variable} ${inter.variable} ${notoDeva.variable}`}>
      <body className="hero-light flex min-h-dvh flex-col antialiased">
        <header className="mx-auto flex h-16 w-full max-w-3xl items-center px-4 sm:px-6">
          <Link href="/" aria-label="iamin365 home">
            <Logo className="h-8 w-auto" />
          </Link>
        </header>
        <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center px-4 pb-24 sm:px-6">
          <p className="font-display text-sm font-semibold text-accent-700">404</p>
          <h1 className="mt-3 font-display text-[2.2rem] font-extrabold leading-[1.05] tracking-[-0.03em] text-navy-900 sm:text-[3.2rem]">This page isn&rsquo;t here.</h1>
          <p className="mt-4 max-w-md text-lg leading-relaxed text-navy-900/75">The link may be old or mistyped. Everything about iamin365 starts from the home page.</p>
          <p lang="hi" className="mt-2 max-w-md text-[15px] leading-relaxed text-navy-900/70" style={{ fontFamily: 'var(--font-noto-deva), sans-serif' }}>
            यह पेज नहीं मिला। लिंक पुराना या गलत हो सकता है।
          </p>
          <div className="mt-8 flex flex-col items-start gap-3 sm:flex-row">
            <Link href="/" className="inline-flex min-h-12 items-center gap-2 rounded-full bg-accent-600 px-6 py-3 font-semibold text-white hover:bg-accent-700">
              Go to the home page <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
            <Link href="/hi" lang="hi" className="inline-flex min-h-12 items-center rounded-full px-5 py-3 font-semibold text-navy-900 ring-1 ring-inset ring-navy-900/15 hover:bg-white">
              हिंदी होम पेज
            </Link>
          </div>
        </main>
      </body>
    </html>
  );
}
