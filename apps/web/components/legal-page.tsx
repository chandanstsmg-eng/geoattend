import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { Logo } from './logo';
import { SiteFooterLinks } from './footer-links';
import { site } from '@/lib/site';

// Shared frame for the legal pages (privacy, terms): a plain header, readable prose, a short footer.
// The text of each page lives in its own route file so a lawyer can review it in one place.

export function LegalPage({ title, updated, children }: { title: string; updated: string; children: React.ReactNode }) {
  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:text-navy-900">
        Skip to content
      </a>
      <header className="border-b border-navy-900/10 bg-white">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between px-4 sm:px-6">
          <Link href="/" aria-label="iamin365 home">
            <Logo className="h-8 w-auto" />
          </Link>
          <Link href="/" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-navy-900 hover:text-navy-700">
            <ArrowLeft className="h-4 w-4" aria-hidden /> Home
          </Link>
        </div>
      </header>
      <main id="main" className="bg-white">
        <article className="legal mx-auto max-w-3xl px-4 pb-20 pt-10 sm:px-6 sm:pt-14">
          <h1 className="font-display text-[2rem] font-bold leading-tight tracking-[-0.02em] text-navy-900 sm:text-[2.6rem]">{title}</h1>
          <p className="mt-3 text-sm text-slate">Last updated {updated}</p>
          {children}
        </article>
      </main>
      <footer className="bg-navy-950 py-8 text-sm text-navy-100/80">
        <div className="mx-auto flex max-w-3xl flex-col gap-3 px-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>© {new Date().getFullYear()} Dhisha AI</p>
          <SiteFooterLinks />
        </div>
      </footer>
    </>
  );
}

/** How to reach us about the policy: the configured e-mail address, or the contact options on the home page. */
export function ContactLine() {
  return site.email ? (
    <a href={`mailto:${site.email}`}>{site.email}</a>
  ) : (
    <>
      the contact options on the <Link href="/">iamin365 home page</Link>
    </>
  );
}
