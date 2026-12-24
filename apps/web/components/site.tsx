import Link from 'next/link';
import { ArrowDown, ArrowRight, Check, ChevronDown, Languages, Mail, MessageCircle, Phone, MapPin, Users, Wallet, Sparkles } from 'lucide-react';
import { copy, type Lang } from '@/lib/i18n';
import { hasContact, site } from '@/lib/site';
import { DashboardLink } from './dashboard-link';
import { SiteFooterLinks } from './footer-links';
import { HeroVisual } from './hero-visual';
import { Logo } from './logo';
import { DhishaaiLogo } from './dhishaai-logo';
import { Nav } from './nav';
import { MotionRoot } from './motion';

const container = 'mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8';
const btnPrimary =
  'btn inline-flex whitespace-nowrap min-h-12 items-center justify-center gap-2 rounded-full bg-accent-600 px-6 py-3 font-semibold text-white shadow-[0_10px_24px_-12px_rgb(186_87_0/0.9)] hover:bg-accent-700 hover:shadow-[0_14px_28px_-12px_rgb(186_87_0/0.9)]';
const btnQuiet = 'btn group inline-flex whitespace-nowrap min-h-12 items-center justify-center gap-2.5 rounded-full px-5 py-3 font-semibold text-navy-900 ring-1 ring-inset ring-navy-900/15 hover:bg-white hover:ring-navy-900/25';
const btnOnDark = 'btn inline-flex min-h-12 items-center justify-center gap-2 rounded-full px-6 py-3 font-semibold text-white ring-1 ring-inset ring-white/30 hover:bg-white/10';

/** The small label over each section. */
function Kicker({ children, light, className = '' }: { children: React.ReactNode; light?: boolean; className?: string }) {
  return <p className={`font-display text-[13px] font-semibold tracking-[0.04em] ${light ? 'text-accent-400' : 'text-accent-700'} ${className}`}>{children}</p>;
}

const h2 = 'font-display text-[1.9rem] font-bold leading-[1.08] tracking-[-0.025em] text-balance sm:text-[2.4rem] lg:text-[2.8rem]';
const pillarIcons = [MapPin, Users, Wallet];

export function Site({ lang }: { lang: Lang }) {
  const t = copy[lang];
  const home = lang === 'en' ? '/' : '/hi';
  const other = lang === 'en' ? '/hi' : '/';
  const otherLang = lang === 'en' ? 'hi' : 'en';
  const navLinks = [
    ['#features', t.nav.features],
    ['#editions', t.nav.editions],
    ['#faq', t.nav.faq],
  ] as const;
  const talkHref = site.whatsapp ? `https://wa.me/${site.whatsapp}` : site.phone ? `tel:${site.phone}` : site.email ? `mailto:${site.email}` : '';

  return (
    <>
      <MotionRoot />
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:text-navy-900">
        {t.nav.skip}
      </a>

      {/* The header sits at page level so it stays on screen for the whole page. */}
      <Nav links={navLinks} home={home} other={other} otherLang={otherLang} t={t.nav} />

      <div className="hero-light -mt-[72px] pt-[72px]">
        {/* ── Hero ───────────────────────────────────────────────────────────── */}
        <section aria-labelledby="hero-title" className="overflow-x-clip pb-16 pt-8 sm:pt-12 lg:pb-20 lg:pt-14">
          <div className={`${container} grid items-center gap-10 lg:grid-cols-[0.95fr_1.05fr] lg:gap-14`}>
            <div>
              <a href="#editions" className="reveal-now inline-flex items-center gap-2 rounded-full bg-white/80 py-1 pl-1 pr-3 text-[13px] text-navy-900/80 ring-1 ring-navy-900/10 transition-colors hover:bg-white">
                <span className="inline-flex items-center gap-1 rounded-full bg-accent-600 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white">
                  <Sparkles className="h-3 w-3" aria-hidden /> {t.hero.newTag}
                </span>
                {t.hero.news}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </a>
              <h1 id="hero-title" className="reveal-now mt-6 font-display text-[2.3rem] font-extrabold leading-[1.04] tracking-[-0.035em] text-navy-900 min-[400px]:text-[2.6rem] sm:text-[3.4rem] xl:text-[4.2rem]" style={{ ['--i' as string]: 1 }}>
                <span className="block">{t.hero.title1}</span>
                <span className="block text-navy-900/45">
                  {t.hero.title2} <span className="text-accent-600">{t.hero.titleMark}</span>
                </span>
              </h1>
              <p className="reveal-now mt-6 max-w-md text-lg leading-relaxed text-navy-900/75" style={{ ['--i' as string]: 2 }}>
                {t.hero.lead}
              </p>
              <div className="reveal-now mt-8 flex flex-col items-start gap-3 sm:flex-row" style={{ ['--i' as string]: 3 }}>
                <DashboardLink path="/signup" className={btnPrimary}>
                  {t.hero.primary} <ArrowRight className="h-4 w-4" aria-hidden />
                </DashboardLink>
                <a href="#features" className={btnQuiet}>
                  {t.hero.secondary}
                  <ArrowDown className="h-4 w-4 transition-transform duration-300 group-hover:translate-y-0.5" aria-hidden />
                </a>
              </div>
              <ul className="reveal-now mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm text-navy-900/70" style={{ ['--i' as string]: 4 }}>
                {t.hero.points.map((p) => (
                  <li key={p} className="flex items-center gap-2">
                    <Check className="h-4 w-4 shrink-0 text-teal-600" strokeWidth={2.5} aria-hidden />
                    {p}
                  </li>
                ))}
              </ul>
            </div>
            <div className="reveal-now hidden sm:block" style={{ ['--i' as string]: 2 }}>
              <HeroVisual d={t.demo} caption={t.mock.example} />
            </div>
          </div>
        </section>
      </div>

      <main id="main">
        {/* ── What you get: three pillars ──────────────────────────────────── */}
        <section id="features" aria-labelledby="features-title" className="bg-white py-16 sm:py-20">
          <div className={container}>
            <Kicker className="reveal">{t.features.kicker}</Kicker>
            <h2 id="features-title" className={`reveal mt-3 max-w-2xl ${h2} text-navy-900`} style={{ ['--i' as string]: 1 }}>
              {t.features.title}
            </h2>
            <ul className="mt-10 grid gap-5 md:grid-cols-3">
              {t.features.groups.map((g, i) => {
                const Icon = pillarIcons[i];
                return (
                  <li key={g.t} className="reveal rounded-[20px] bg-canvas p-6 ring-1 ring-navy-900/[0.06] sm:p-7" style={{ ['--i' as string]: i }}>
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-navy-850 text-white">
                      <Icon className="h-5 w-5" aria-hidden />
                    </span>
                    <h3 className="mt-5 font-display text-xl font-semibold tracking-[-0.015em] text-navy-900">{g.t}</h3>
                    <p className="mt-1 text-sm text-slate">{g.d}</p>
                    <ul className="mt-5 space-y-2.5 text-[15px] text-navy-900/80">
                      {g.items.map((x) => (
                        <li key={x} className="flex gap-2.5">
                          <Check className="mt-1 h-4 w-4 shrink-0 text-teal-600" strokeWidth={2.5} aria-hidden />
                          {x}
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>

        {/* ── Editions ─────────────────────────────────────────────────────── */}
        <section id="editions" aria-labelledby="editions-title" className="grain relative overflow-hidden bg-navy-900 py-16 text-white sm:py-20">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_70%_at_85%_20%,rgb(20_97_138/0.55),transparent_70%)]" aria-hidden />
          <div className={`${container} relative`}>
            <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr] lg:items-end lg:gap-16">
              <div>
                <Kicker light className="reveal">
                  {t.editions.kicker}
                </Kicker>
                <h2 id="editions-title" className={`reveal mt-3 ${h2} text-white`} style={{ ['--i' as string]: 1 }}>
                  {t.editions.title}
                </h2>
              </div>
              <p className="reveal text-[17px] leading-relaxed text-navy-100/85" style={{ ['--i' as string]: 2 }}>
                {t.editions.lead}
              </p>
            </div>

            <ol className="mt-10 grid gap-5 lg:grid-cols-3">
              {t.editions.items.map((e, i) => {
                const top = i === t.editions.items.length - 1;
                return (
                  <li
                    key={e.name}
                    className={`reveal relative flex flex-col rounded-[20px] p-6 sm:p-7 ${top ? 'bg-white text-navy-900 shadow-[0_24px_60px_-30px_rgb(0_0_0/0.6)]' : 'crystal crystal-dark'}`}
                    style={{ ['--i' as string]: i }}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="font-display text-2xl font-bold tracking-[-0.02em]">{e.name}</h3>
                      {top && <span className="rounded-full bg-accent-50 px-2.5 py-1 text-xs font-semibold text-accent-700 ring-1 ring-accent-100">{t.editions.popular}</span>}
                    </div>
                    <p className={`mt-1 text-sm ${top ? 'text-slate' : 'text-navy-100/75'}`}>{e.fit}</p>
                    <p className={`mt-5 border-y py-3 text-sm font-semibold ${top ? 'border-navy-900/10' : 'border-white/12'}`}>{e.limit}</p>
                    {i > 0 && <p className={`mt-4 text-xs font-semibold uppercase tracking-wide ${top ? 'text-navy-900/50' : 'text-navy-100/60'}`}>{t.editions.plus}</p>}
                    <ul className={`space-y-2.5 text-[15px] ${i > 0 ? 'mt-3' : 'mt-4'}`}>
                      {e.items.map((x) => (
                        <li key={x} className="flex gap-2.5">
                          <Check className={`mt-1 h-4 w-4 shrink-0 ${top ? 'text-teal-600' : 'text-teal-300'}`} strokeWidth={2.5} aria-hidden />
                          {x}
                        </li>
                      ))}
                    </ul>
                    <div className="mt-auto pt-7">
                      {i === 0 || !talkHref ? (
                        <DashboardLink path="/signup" className={`${top ? btnPrimary : btnOnDark} w-full`}>
                          {i === 0 ? t.editions.trial : t.editions.upgrade} <ArrowRight className="h-4 w-4" aria-hidden />
                        </DashboardLink>
                      ) : (
                        <a href={talkHref} className={`${top ? btnPrimary : btnOnDark} w-full`}>
                          <MessageCircle className="h-4 w-4" aria-hidden /> {t.editions.talk}
                        </a>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          </div>
        </section>

        {/* ── FAQ and get started ─────────────────────────────────────────── */}
        <section id="faq" aria-labelledby="faq-title" className="py-16 sm:py-20">
          <div className={`${container} grid gap-10 lg:grid-cols-[1fr_1.6fr] lg:gap-16`}>
            <div className="lg:self-start">
              <Kicker className="reveal">{t.faq.kicker}</Kicker>
              <h2 id="faq-title" className={`reveal mt-3 ${h2} text-navy-900`} style={{ ['--i' as string]: 1 }}>
                {t.faq.title}
              </h2>
              <div className="reveal mt-8 rounded-[20px] bg-navy-900 p-6 text-white sm:p-7" style={{ ['--i' as string]: 2 }}>
                <p id="cta-title" className="font-display text-xl font-semibold">{t.cta.title}</p>
                <p className="mt-2 text-[15px] leading-relaxed text-navy-100/85">{t.cta.lead}</p>
                <div className="mt-6 flex flex-col gap-3 sm:flex-row lg:flex-col xl:flex-row">
                  <DashboardLink path="/signup" className={btnPrimary}>
                    {t.cta.primary} <ArrowRight className="h-4 w-4" aria-hidden />
                  </DashboardLink>
                  {talkHref && (
                    <a href={talkHref} className={btnOnDark}>
                      <MessageCircle className="h-4 w-4" aria-hidden /> {t.cta.talk}
                    </a>
                  )}
                </div>
              </div>
            </div>
            <div className="border-b border-navy-900/10">
              {t.faq.items.map((f) => (
                <details key={f.q} className="faq-item group border-t border-navy-900/10">
                  <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-6 py-5 font-display text-[17px] font-semibold tracking-[-0.01em] text-navy-900 transition-colors hover:text-navy-700">
                    {f.q}
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full ring-1 ring-navy-900/15 transition-[transform,background-color] duration-500 group-open:rotate-180 group-open:bg-navy-850 group-open:text-white">
                      <ChevronDown className="h-4 w-4" aria-hidden />
                    </span>
                  </summary>
                  <p className="max-w-2xl pb-6 pr-12 leading-relaxed text-slate">{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* ── Footer ───────────────────────────────────────────────────────── */}
      <footer className="bg-navy-950 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-12 text-sm text-navy-100/80">
        <div className={`${container} grid gap-10 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr]`}>
          <div>
            <Link href={home} aria-label={t.nav.home} className="inline-block">
              <Logo light className="h-9 w-auto" />
            </Link>
            <p className="mt-4 max-w-sm leading-relaxed">{t.footer.tagline}</p>
            <div className="mt-6">
              <p className="text-xs font-medium uppercase tracking-wider text-navy-100/60">{t.footer.by}</p>
              <DhishaaiLogo onDark className="mt-2.5 h-16" />
              <p className="mt-3">{t.footer.madeIn}</p>
            </div>
          </div>
          <div>
            <h2 className="font-display font-semibold text-white">{t.footer.product}</h2>
            <ul className="mt-4 space-y-2.5">
              {navLinks.map(([href, label]) => (
                <li key={href}>
                  <a href={href} className="transition-colors hover:text-white">
                    {label}
                  </a>
                </li>
              ))}
              <li>
                <DashboardLink className="transition-colors hover:text-white">{t.nav.login}</DashboardLink>
              </li>
              <li>
                <DashboardLink path="/signup" className="transition-colors hover:text-white">
                  {t.nav.demo}
                </DashboardLink>
              </li>
            </ul>
          </div>
          {hasContact && (
            <div>
              <h2 className="font-display font-semibold text-white">{t.footer.contact}</h2>
              <ul className="mt-4 space-y-2.5">
                {site.phone && (
                  <li>
                    <a href={`tel:${site.phone}`} className="inline-flex items-center gap-2 hover:text-white">
                      <Phone className="h-4 w-4" aria-hidden /> {site.phone}
                    </a>
                  </li>
                )}
                {site.whatsapp && (
                  <li>
                    <a href={`https://wa.me/${site.whatsapp}`} className="inline-flex items-center gap-2 hover:text-white">
                      <MessageCircle className="h-4 w-4" aria-hidden /> {t.footer.whatsapp}
                    </a>
                  </li>
                )}
                {site.email && (
                  <li>
                    <a href={`mailto:${site.email}`} className="inline-flex items-center gap-2 break-all hover:text-white">
                      <Mail className="h-4 w-4 shrink-0" aria-hidden /> {site.email}
                    </a>
                  </li>
                )}
              </ul>
            </div>
          )}
        </div>
        <div className={`${container} mt-10 flex flex-col gap-3 border-t border-white/10 pt-5 text-xs sm:flex-row sm:flex-wrap sm:items-center sm:justify-between`}>
          <p>
            © {new Date().getFullYear()} Dhisha AI. {t.footer.rights}
          </p>
          <SiteFooterLinks lang={lang} />
          <Link href={other} hrefLang={otherLang} lang={otherLang} className="inline-flex items-center gap-1.5 hover:text-white">
            <Languages className="h-3.5 w-3.5" aria-hidden /> {t.nav.lang}
          </Link>
        </div>
      </footer>
    </>
  );
}
