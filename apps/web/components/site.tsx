import Link from 'next/link';
import { ArrowRight, ArrowDown, Languages, Mail, MessageCircle, Phone, Plus, Sparkles } from 'lucide-react';
import { copy, type Lang } from '@/lib/i18n';
import { hasContact, site } from '@/lib/site';
import { DashboardLink } from './dashboard-link';
import { Logo } from './logo';
import { Nav } from './nav';
import { MotionRoot } from './motion';
import { Shot } from './shot';
import { ProductTour } from './product-tour';
import { Editions } from './editions';

const container = 'mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8';
const btnPrimary =
  'btn inline-flex whitespace-nowrap min-h-12 items-center justify-center gap-2 rounded-full bg-accent-600 px-6 py-3 font-semibold text-white shadow-[0_1px_0_rgb(255_255_255/0.25)_inset,0_10px_24px_-12px_rgb(186_87_0/0.9)] hover:bg-accent-700 hover:shadow-[0_1px_0_rgb(255_255_255/0.25)_inset,0_14px_28px_-12px_rgb(186_87_0/0.9)]';
const btnQuiet = 'btn group inline-flex whitespace-nowrap min-h-12 items-center justify-center gap-2.5 rounded-full px-5 py-3 font-semibold text-navy-900 ring-1 ring-inset ring-navy-900/15 hover:bg-white hover:ring-navy-900/25';
const btnOnDark = 'btn inline-flex whitespace-nowrap min-h-12 items-center justify-center gap-2 rounded-full px-6 py-3 font-semibold text-white ring-1 ring-inset ring-white/25 hover:bg-white/10';

/** The small label over each section. */
function Kicker({ children, light, className = '' }: { children: React.ReactNode; light?: boolean; className?: string }) {
  return (
    <p className={`flex items-center gap-2.5 text-[12.5px] font-semibold uppercase tracking-[0.12em] ${light ? 'text-navy-200' : 'text-navy-900/55'} ${className}`}>
      <span className="h-px w-6 bg-accent-500" aria-hidden />
      {children}
    </p>
  );
}

const h2 = 'font-display text-[2rem] font-semibold leading-[1.06] tracking-[-0.03em] text-balance sm:text-[2.5rem] lg:text-[2.9rem]';

export function Site({ lang }: { lang: Lang }) {
  const t = copy[lang];
  const home = lang === 'en' ? '/' : '/hi';
  const other = lang === 'en' ? '/hi' : '/';
  const otherLang = lang === 'en' ? 'hi' : 'en';
  const navLinks = [
    ['#product', t.nav.features],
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

      {/* ── Hero: an editorial headline over the real product ─────────────────────────────────────── */}
      <div className="hero-light -mt-[72px] overflow-x-clip pt-[72px]">
        <section aria-labelledby="hero-title" className="pt-8 sm:pt-12 lg:pt-14">
          <div className={`${container} grid grid-cols-[minmax(0,1fr)] items-end gap-8 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] lg:gap-16`}>
            <div>
              <a href="#editions" className="reveal group inline-flex max-w-full items-center gap-2.5 rounded-full bg-white/70 py-1 pl-1 pr-3.5 text-[13px] text-navy-900/75 shadow-[0_1px_0_rgb(255_255_255)_inset] ring-1 ring-navy-900/[0.08] backdrop-blur transition-colors hover:bg-white">
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-navy-850 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-white">
                  <Sparkles className="h-3 w-3 text-accent-400" aria-hidden /> {t.hero.newTag}
                </span>
                <span className="truncate">{t.hero.news}</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 transition-transform duration-300 group-hover:translate-x-0.5" aria-hidden />
              </a>
              <h1 id="hero-title" className="reveal mt-7 font-display text-[2.6rem] font-semibold leading-[0.98] tracking-[-0.045em] text-navy-900 min-[400px]:text-[3.2rem] sm:text-[4.6rem] lg:text-[5.4rem] xl:text-[6.2rem]" style={{ ['--i' as string]: 1 }}>
                <span className="block">{t.hero.head1}</span>
                <span className="block text-navy-900/35">
                  {t.hero.head2}
                  <span className="text-accent-500">.</span>
                </span>
              </h1>
            </div>
            <div className="lg:pb-2">
              <p className="reveal max-w-md text-[1.15rem] leading-relaxed text-navy-900/80 sm:text-[1.25rem]" style={{ ['--i' as string]: 2 }}>
                {t.hero.sub}
              </p>
              <p className="reveal mt-3 max-w-md text-[15px] leading-relaxed text-slate" style={{ ['--i' as string]: 3 }}>
                {t.hero.forWho}
              </p>
              <div className="reveal mt-7 flex flex-col gap-3 min-[420px]:flex-row" style={{ ['--i' as string]: 4 }}>
                <DashboardLink path="/signup" className={btnPrimary}>
                  {t.hero.primary} <ArrowRight className="h-4 w-4" aria-hidden />
                </DashboardLink>
                <a href="#product" className={btnQuiet}>
                  {t.hero.secondary}
                  <ArrowDown className="h-4 w-4 transition-transform duration-300 group-hover:translate-y-0.5" aria-hidden />
                </a>
              </div>
            </div>
          </div>

          {/* The stage: the real Overview, with the real payslip resting on it. */}
          <figure className={`${container} relative mt-10 sm:mt-12 lg:mt-14`}>
            <div className="reveal fade-bottom relative max-h-[260px] overflow-hidden px-1 pt-1 min-[480px]:max-h-[340px] sm:max-h-[420px] lg:max-h-[480px] lg:px-4" style={{ ['--i' as string]: 3 }}>
              <Shot k="overview" alt={t.hero.shotAlt} sizes="(min-width: 1280px) 1200px, (min-width: 640px) 96vw, 170vw" priority className="w-[170%] sm:w-full" />
            </div>
            <div className="reveal pointer-events-none absolute right-6 top-[14%] hidden w-[25%] max-w-[320px] md:block lg:right-12" style={{ ['--i' as string]: 6 }}>
              <Shot k="payslip" alt={t.hero.payslipAlt} sizes="330px" className="rotate-[1.2deg]" />
            </div>
            <figcaption className="mt-3 flex items-center gap-2 text-xs text-slate lg:px-4">
              <span className="h-1.5 w-1.5 rounded-full bg-teal-500" aria-hidden />
              {t.hero.shotNote}
            </figcaption>
          </figure>
        </section>
      </div>

      <main id="main">
        {/* ── The product: three pillars, one stage ──────────────────────────────────────────────── */}
        <section id="product" aria-labelledby="product-title" className="grain relative mt-10 overflow-hidden bg-navy-900 py-16 text-white sm:py-20">
          <div className={`${container} relative`}>
            <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr] lg:items-end lg:gap-16">
              <div>
                <Kicker light className="reveal">
                  {t.tour.kicker}
                </Kicker>
                <h2 id="product-title" className={`reveal mt-4 ${h2} text-white`} style={{ ['--i' as string]: 1 }}>
                  {t.tour.title}
                </h2>
              </div>
              <p className="reveal max-w-lg text-[17px] leading-relaxed text-navy-100/80" style={{ ['--i' as string]: 2 }}>
                {t.tour.lead}
              </p>
            </div>
            <div className="reveal mt-10 lg:mt-12" style={{ ['--i' as string]: 3 }}>
              <ProductTour c={t.tour} />
            </div>
          </div>
        </section>

        {/* ── Editions ───────────────────────────────────────────────────────────────────────────── */}
        <section id="editions" aria-labelledby="editions-title" className="py-16 sm:py-20">
          <div className={container}>
            <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr] lg:items-end lg:gap-16">
              <div>
                <Kicker className="reveal">{t.editions.kicker}</Kicker>
                <h2 id="editions-title" className={`reveal mt-4 ${h2} text-navy-900`} style={{ ['--i' as string]: 1 }}>
                  {t.editions.title}
                </h2>
              </div>
              <p className="reveal max-w-lg text-[17px] leading-relaxed text-slate" style={{ ['--i' as string]: 2 }}>
                {t.editions.lead}
              </p>
            </div>
            <div className="reveal mt-10" style={{ ['--i' as string]: 3 }}>
              <Editions c={t.editions} talkHref={talkHref} />
            </div>
          </div>
        </section>

        {/* ── Questions ──────────────────────────────────────────────────────────────────────────── */}
        <section id="faq" aria-labelledby="faq-title" className="border-t border-navy-900/[0.06] bg-white py-16 sm:py-20">
          <div className={`${container} grid gap-8 lg:grid-cols-[1fr_1.7fr] lg:gap-20`}>
            <div>
              <Kicker className="reveal">{t.faq.kicker}</Kicker>
              <h2 id="faq-title" className={`reveal mt-4 ${h2} text-navy-900`} style={{ ['--i' as string]: 1 }}>
                {t.faq.title}
              </h2>
            </div>
            <div className="border-b border-navy-900/10">
              {t.faq.items.map((f) => (
                <details key={f.q} className="faq-item group border-t border-navy-900/10">
                  <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-6 py-5 font-display text-[17px] font-medium tracking-[-0.01em] text-navy-900 transition-colors hover:text-accent-700">
                    {f.q}
                    <Plus className="h-5 w-5 shrink-0 text-navy-900/45 transition-transform duration-500 ease-out group-open:rotate-45 group-open:text-accent-600" aria-hidden />
                  </summary>
                  <p className="max-w-2xl pb-6 pr-10 leading-relaxed text-slate">{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>
      </main>

      {/* ── Footer: the last call to action, then the small print ──────────────────────────────── */}
      <footer className="grain relative overflow-hidden bg-navy-950 text-sm text-navy-100/75">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(55%_80%_at_90%_0%,rgb(20_97_138/0.45),transparent_70%)]" aria-hidden />
        <div className={`${container} relative`}>
          <div className="grid gap-8 border-b border-white/10 py-12 lg:grid-cols-[1.4fr_1fr] lg:items-center">
            <div>
              <h2 className="font-display text-[1.7rem] font-semibold leading-tight tracking-[-0.025em] text-white sm:text-[2rem]">{t.cta.title}</h2>
              <p className="mt-3 max-w-xl text-[15px] leading-relaxed">{t.cta.lead}</p>
            </div>
            <div className="flex flex-col gap-3 sm:flex-row lg:justify-end">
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

          <div className="grid gap-8 py-10 sm:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr]">
            <div>
              <Link href={home} aria-label={t.nav.home} className="inline-block">
                <Logo light className="h-8 w-auto" />
              </Link>
              <p className="mt-4 max-w-sm leading-relaxed">
                {t.footer.by} <span className="font-semibold text-white">Dhisha AI</span> · {t.footer.madeIn}
              </p>
            </div>
            <div>
              <h2 className="font-display text-[13px] font-semibold uppercase tracking-[0.1em] text-white/90">{t.footer.product}</h2>
              <ul className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2.5">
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
                <h2 className="font-display text-[13px] font-semibold uppercase tracking-[0.1em] text-white/90">{t.footer.contact}</h2>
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

          <div className="flex flex-col gap-2 border-t border-white/10 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-5 text-xs sm:flex-row sm:justify-between">
            <p>
              © {new Date().getFullYear()} Dhisha AI. {t.footer.rights}
            </p>
            <Link href={other} hrefLang={otherLang} lang={otherLang} className="inline-flex items-center gap-1.5 hover:text-white">
              <Languages className="h-3.5 w-3.5" aria-hidden /> {t.nav.lang}
            </Link>
          </div>
        </div>
      </footer>
    </>
  );
}
