import Link from 'next/link';
import { ArrowDown, ArrowRight, Check, ChevronDown, Languages, Mail, MessageCircle, Phone, BadgeCheck } from 'lucide-react';
import { copy, type Lang } from '@/lib/i18n';
import { hasContact, site } from '@/lib/site';
import { DashboardLink } from './dashboard-link';
import { HeroVisual } from './hero-visual';
import { AccuracyDiagram } from './accuracy-diagram';
import { PayslipCard } from './product-visuals';
import { Logo } from './logo';
import { Nav } from './nav';
import { MotionRoot } from './motion';
import { Showcase } from './showcase';
import { Photo } from './photo';
import { ReportPreview } from './product';
import { CityMap } from './city-map';
import { HoursByType } from './hours-chart';

const container = 'mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-8';
const btnPrimary =
  'btn inline-flex whitespace-nowrap min-h-12 items-center justify-center gap-2 rounded-full bg-accent-600 px-6 py-3 font-semibold text-white shadow-[0_10px_24px_-12px_rgb(186_87_0/0.9)] hover:bg-accent-700 hover:shadow-[0_14px_28px_-12px_rgb(186_87_0/0.9)]';
const btnQuiet = 'btn group inline-flex whitespace-nowrap min-h-12 items-center justify-center gap-2.5 rounded-full px-5 py-3 font-semibold text-navy-900 ring-1 ring-inset ring-navy-900/15 hover:bg-white hover:ring-navy-900/25';
const btnOnDark = 'btn inline-flex min-h-12 items-center justify-center gap-2 rounded-full px-6 py-3 font-semibold text-white ring-1 ring-inset ring-white/30 hover:bg-white/10';

/** The numbered label over each chapter of the page. */
function Kicker({ children, light, className = '' }: { children: React.ReactNode; light?: boolean; className?: string }) {
  return <p className={`font-display text-[13px] font-semibold tracking-[0.04em] ${light ? 'text-accent-400' : 'text-accent-700'} ${className}`}>{children}</p>;
}

const h2 = 'font-display text-[2rem] font-bold leading-[1.08] tracking-[-0.025em] text-balance sm:text-[2.6rem] lg:text-[3.1rem]';

/** Numbered points with hairlines between them: no icon squares. */
function Points({ items, light, cols = 'sm:grid-cols-2' }: { items: { t: string; d: string }[]; light?: boolean; cols?: string }) {
  return (
    <ol className={`grid gap-x-10 ${cols}`}>
      {items.map((p, i) => (
        <li key={p.t} className={`reveal grid grid-cols-[2.25rem_1fr] border-t py-5 ${light ? 'border-white/12' : 'border-navy-900/10'}`} style={{ ['--i' as string]: i }}>
          <span className={`font-display text-sm font-semibold tabular-nums ${light ? 'text-navy-300' : 'text-navy-900/35'}`}>{String(i + 1).padStart(2, '0')}</span>
          <div>
            <h3 className={`font-display text-[17px] font-semibold tracking-[-0.01em] ${light ? 'text-white' : 'text-navy-900'}`}>{p.t}</h3>
            <p className={`mt-1.5 text-[15px] leading-relaxed ${light ? 'text-navy-100/85' : 'text-slate'}`}>{p.d}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function Site({ lang }: { lang: Lang }) {
  const t = copy[lang];
  const home = lang === 'en' ? '/' : '/hi';
  const other = lang === 'en' ? '/hi' : '/';
  const otherLang = lang === 'en' ? 'hi' : 'en';
  const navLinks = [
    ['#how', t.nav.how],
    ['#attendance', t.nav.attendance],
    ['#payroll', t.nav.payroll],
    ['#reports', t.nav.reports],
    ['#privacy', t.nav.privacy],
    ['#faq', t.nav.faq],
  ] as const;
  const talkHref = site.whatsapp ? `https://wa.me/${site.whatsapp}` : site.phone ? `tel:${site.phone}` : site.email ? `mailto:${site.email}` : '';
  const industries = [
    { k: 'security', label: t.who.items[0], cls: 'lg:col-span-5 lg:row-span-2 aspect-[4/5] lg:aspect-auto' },
    { k: 'construction', label: t.who.items[1], cls: 'lg:col-span-7 aspect-[16/10] lg:aspect-auto' },
    { k: 'factory', label: t.who.items[2], cls: 'lg:col-span-4 aspect-[4/3] lg:aspect-auto' },
    { k: 'facility', label: t.who.items[3], cls: 'lg:col-span-3 aspect-[4/3] lg:aspect-auto' },
    { k: 'retail', label: t.who.items[4], cls: 'lg:col-span-4 aspect-[4/3] lg:aspect-auto' },
    { k: 'warehouse', label: t.who.items[6], cls: 'lg:col-span-4 aspect-[4/3] lg:aspect-auto' },
    { k: 'hospitality', label: t.who.items[7], cls: 'lg:col-span-4 aspect-[4/3] lg:aspect-auto' },
  ] as const;
  const alsoFor = [t.who.items[5], t.who.items[8]];

  return (
    <>
      <MotionRoot />
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:text-navy-900">
        {t.nav.skip}
      </a>

      <div className="hero-light">
        <Nav links={navLinks} home={home} other={other} otherLang={otherLang} t={t.nav} />

        {/* ── Hero ───────────────────────────────────────────────────────────── */}
        <section aria-labelledby="hero-title" className="overflow-x-clip pb-20 pt-10 sm:pt-16 lg:pb-28 lg:pt-20">
          <div className={container}>
            <p className="reveal flex items-center gap-3 text-[13px] font-semibold tracking-[0.06em] text-navy-900/60">
              <span className="h-px w-8 bg-accent-500" aria-hidden />
              {t.hero.badge}
            </p>
            <h1 id="hero-title" className="reveal mt-6 font-display text-[2.3rem] font-extrabold leading-[1.04] tracking-[-0.035em] min-[400px]:text-[2.6rem] text-navy-900 sm:text-[3.6rem] lg:text-[4.6rem] xl:text-[5.4rem]" style={{ ['--i' as string]: 1 }}>
              <span className="block">{t.hero.title1}</span>
              <span className="block text-navy-900/45">
                {t.hero.title2} <span className="text-accent-600">{t.hero.titleMark}</span>
              </span>
            </h1>
          </div>
          <div className={`${container} mt-12 grid items-start gap-12 lg:mt-14 lg:grid-cols-[0.78fr_1.22fr] lg:gap-14 xl:gap-20`}>
            <div className="max-w-md lg:pt-12">
              <p className="reveal text-lg leading-relaxed text-navy-900/75 sm:text-[1.2rem]" style={{ ['--i' as string]: 2 }}>
                {t.hero.lead}
              </p>
              <div className="reveal mt-9 flex flex-col items-start gap-3 sm:flex-row lg:flex-col" style={{ ['--i' as string]: 3 }}>
                <DashboardLink path="/signup" className={btnPrimary}>
                  {t.hero.primary} <ArrowRight className="h-4 w-4" aria-hidden />
                </DashboardLink>
                <a href="#problem" className={btnQuiet}>
                  {t.hero.secondary}
                  <ArrowDown className="h-4 w-4 transition-transform duration-300 group-hover:translate-y-0.5" aria-hidden />
                </a>
              </div>
              <ul className="reveal mt-10 flex flex-col gap-2.5 border-t border-navy-900/10 pt-6 text-sm text-navy-900/70" style={{ ['--i' as string]: 4 }}>
                {t.hero.points.map((p) => (
                  <li key={p} className="flex items-center gap-2">
                    <Check className="h-4 w-4 shrink-0 text-teal-600" strokeWidth={2.5} aria-hidden />
                    {p}
                  </li>
                ))}
              </ul>
            </div>
            <div className="reveal" style={{ ['--i' as string]: 2 }}>
              <HeroVisual d={t.demo} caption={t.mock.example} />
            </div>
          </div>
        </section>
      </div>

      <main id="main">
        {/* ── 01 The problem: a full-bleed photograph ───────────────────────── */}
        <section id="problem" aria-labelledby="problem-title" className="relative isolate flex min-h-[640px] items-end overflow-hidden text-white lg:min-h-[86vh]">
          <Photo k="problem" lang={lang} sizes="100vw" parallax tone="left" className="absolute inset-0 -z-10" />
          <div className="pointer-events-none absolute inset-0 -z-10 bg-gradient-to-t from-navy-950/85 via-transparent to-transparent" aria-hidden />
          <div className={`${container} pb-14 pt-32 sm:pb-20`}>
            <Kicker light className="reveal">
              {t.problem.kicker}
            </Kicker>
            <h2 id="problem-title" className={`reveal mt-4 max-w-3xl ${h2} text-white`} style={{ ['--i' as string]: 1 }}>
              {t.problem.title}
            </h2>
            <p className="reveal mt-5 max-w-xl text-lg leading-relaxed text-white/80" style={{ ['--i' as string]: 2 }}>
              {t.problem.lead}
            </p>
            <ul className="mt-12 grid border-t border-white/20 sm:grid-cols-3">
              {t.problem.fragments.map((f, i) => (
                <li key={f} className={`reveal flex items-baseline gap-3 py-5 text-[15px] text-white/85 sm:pr-6 ${i ? 'border-t border-white/15 sm:border-l sm:border-t-0 sm:pl-6' : ''}`} style={{ ['--i' as string]: i + 3 }}>
                  <span className="font-display text-sm font-semibold text-accent-400">{['i', 'ii', 'iii'][i]}</span>
                  {f}
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* ── 02 The solution: typography first, then three steps on one line ── */}
        <section id="how" aria-labelledby="how-title" className="bg-white py-24 sm:py-32">
          <div className={container}>
            <div className="grid gap-8 lg:grid-cols-[1.4fr_1fr] lg:items-end lg:gap-16">
              <div>
                <Kicker className="reveal">{t.how.kicker}</Kicker>
                <h2 id="how-title" className={`reveal mt-4 ${h2} text-navy-900`} style={{ ['--i' as string]: 1 }}>
                  {t.how.title}
                </h2>
              </div>
              <p className="reveal text-lg leading-relaxed text-slate" style={{ ['--i' as string]: 2 }}>
                {t.how.lead}
              </p>
            </div>

            <h3 className="sr-only">{t.how.stepsLabel}</h3>
            <ol className="relative mt-16 grid gap-10 md:grid-cols-3 md:gap-8">
              <span className="absolute left-0 right-0 top-[19px] hidden h-px bg-gradient-to-r from-navy-900/0 via-navy-900/15 to-navy-900/0 md:block" aria-hidden />
              {t.how.steps.map((s, i) => (
                <li key={s.t} className="reveal relative" style={{ ['--i' as string]: i }}>
                  <span className="relative flex h-10 w-10 items-center justify-center rounded-full bg-white font-display text-sm font-bold text-navy-900 ring-1 ring-navy-900/15">
                    {i + 1}
                  </span>
                  <h4 className="mt-6 font-display text-xl font-semibold tracking-[-0.015em] text-navy-900">{s.t}</h4>
                  <p className="mt-2 max-w-sm leading-relaxed text-slate">{s.d}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* ── The product stage ─────────────────────────────────────────────── */}
        <section aria-label={t.showcase.label} className="grain relative overflow-hidden bg-navy-900 py-20 sm:py-28">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(70%_60%_at_75%_40%,rgb(20_97_138/0.55),transparent_70%)]" aria-hidden />
          <div className={`${container} relative`}>
            <Showcase s={t.showcase} d={t.demo} />
          </div>
        </section>

        {/* ── 03 Attendance: diagram under glass, the worker, the rules ──────── */}
        <section id="attendance" aria-labelledby="attendance-title" className="py-24 sm:py-32">
          <div className={container}>
            <div className="grid gap-14 lg:grid-cols-[1fr_1.05fr] lg:gap-20">
              <div className="lg:sticky lg:top-24 lg:self-start">
                <Kicker className="reveal">{t.attendance.kicker}</Kicker>
                <h2 id="attendance-title" className={`reveal mt-4 ${h2} text-navy-900`} style={{ ['--i' as string]: 1 }}>
                  {t.attendance.title}
                </h2>
                <p className="reveal mt-5 max-w-lg text-lg leading-relaxed text-slate" style={{ ['--i' as string]: 2 }}>
                  {t.attendance.lead}
                </p>
                <div className="reveal relative mt-10" style={{ ['--i' as string]: 3 }}>
                  <Photo k="checkin" lang={lang} sizes="(min-width: 1024px) 40vw, 100vw" className="relative aspect-[5/4] rounded-[22px]" />
                  <div className="crystal absolute -bottom-8 right-3 w-[min(78%,340px)] bg-white/80 p-3 sm:right-[-24px] sm:p-4">
                    <AccuracyDiagram legend={t.attendance.legend} bare />
                  </div>
                </div>
              </div>
              <div className="pt-8 lg:pt-28">
                <Points items={t.attendance.points} cols="" />
              </div>
            </div>
          </div>
        </section>

        {/* ── 04 Live workforce: the map, with glass readouts on it ──────────── */}
        <section aria-labelledby="live-title" className="grain relative overflow-hidden bg-navy-950 py-24 text-white sm:py-32">
          <div className={container}>
            <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr] lg:items-end lg:gap-16">
              <div>
                <Kicker light className="reveal">
                  {t.live.kicker}
                </Kicker>
                <h2 id="live-title" className={`reveal mt-4 ${h2} text-white`} style={{ ['--i' as string]: 1 }}>
                  {t.live.title}
                </h2>
              </div>
              <p className="reveal text-lg leading-relaxed text-navy-100/85" style={{ ['--i' as string]: 2 }}>
                {t.live.lead}
              </p>
            </div>

            <figure className="reveal relative mt-14">
              <div className="overflow-hidden rounded-[24px] ring-1 ring-white/10">
                <CityMap d={t.demo} className="aspect-[4/3] sm:aspect-[2.3/1]" />
              </div>
              <div aria-hidden className="pointer-events-none">
                <div className="crystal crystal-dark absolute left-3 top-3 w-[min(46%,250px)] p-3 sm:left-6 sm:top-6 sm:p-4">
                  <p className="text-[11px] text-navy-100/80">{t.demo.sites[0]}</p>
                  <p className="mt-0.5 font-display text-2xl font-bold tabular-nums">
                    <span data-count="14">14</span> <span className="text-sm font-semibold text-navy-100/80">{t.demo.onSite}</span>
                  </p>
                  <p className="mt-2 flex items-center gap-1.5 text-[11px] text-teal-300">
                    <BadgeCheck className="h-3.5 w-3.5" /> {t.demo.zone}
                  </p>
                </div>
                <div className="crystal crystal-dark absolute bottom-3 right-3 hidden w-[260px] p-4 sm:block sm:bottom-6 sm:right-6">
                  <p className="flex items-center gap-2 text-[12px] font-semibold">
                    <span className="h-2 w-2 rounded-full bg-amber-400" /> {t.demo.people[3]}
                  </p>
                  <p className="mt-0.5 pl-4 text-[11px] text-navy-100/80">{t.demo.away}</p>
                  <p className="mt-3 flex items-center gap-2 text-[12px] font-semibold">
                    <span className="h-2 w-2 rounded-full border border-slate-300" /> {t.demo.people[5]}
                  </p>
                  <p className="mt-0.5 pl-4 text-[11px] text-navy-100/80">{t.demo.quiet}</p>
                </div>
              </div>
              <figcaption className="mt-3 text-xs text-navy-200">{t.mock.example}</figcaption>
            </figure>

            <div className="mt-16">
              <Points items={t.live.points} light cols="sm:grid-cols-2 lg:grid-cols-3" />
            </div>
          </div>
        </section>

        {/* ── 05 Payroll: the pipeline and the payslip ───────────────────────── */}
        <section id="payroll" aria-labelledby="payroll-title" className="overflow-x-clip bg-white py-24 sm:py-32">
          <div className={container}>
            <Kicker className="reveal">{t.payroll.kicker}</Kicker>
            <h2 id="payroll-title" className={`reveal mt-4 max-w-3xl ${h2} text-navy-900`} style={{ ['--i' as string]: 1 }}>
              {t.payroll.title}
            </h2>
            <p className="reveal mt-5 max-w-2xl text-lg leading-relaxed text-slate" style={{ ['--i' as string]: 2 }}>
              {t.payroll.lead}
            </p>

            {/* From attendance to payslip, in order */}
            <ol className="reveal mt-12 flex flex-wrap items-center gap-y-3 text-sm font-semibold text-navy-900" style={{ ['--i' as string]: 3 }}>
              {t.payroll.flow.map((f, i) => (
                <li key={f} className="flex items-center">
                  <span className={`rounded-full px-4 py-2 ${i === 3 ? 'bg-accent-50 text-accent-700 ring-1 ring-accent-100' : i === t.payroll.flow.length - 1 ? 'bg-navy-850 text-white' : 'bg-canvas ring-1 ring-navy-900/10'}`}>{f}</span>
                  {i < t.payroll.flow.length - 1 && <ArrowRight className="mx-2 h-4 w-4 text-navy-900/30" aria-hidden />}
                </li>
              ))}
            </ol>

            <div className="mt-16 grid gap-14 lg:grid-cols-[1fr_1.15fr] lg:gap-20">
              <div className="reveal relative lg:sticky lg:top-28 lg:self-start">
                <div className="relative mx-auto max-w-md">
                  <div className="absolute -inset-6 -z-10 rounded-[32px] bg-[radial-gradient(80%_70%_at_50%_40%,#dde9f0,transparent_75%)]" aria-hidden />
                  <PayslipCard s={t.payroll.slip} lang={lang} />
                </div>
              </div>
              <Points items={t.payroll.points} cols="" />
            </div>
          </div>
        </section>

        {/* ── 06 Reports and analytics ─────────────────────────────────────── */}
        <section id="reports" aria-labelledby="reports-title" className="py-24 sm:py-32">
          <div className={container}>
            <div className="grid gap-8 lg:grid-cols-[1.2fr_1fr] lg:items-end lg:gap-16">
              <div>
                <Kicker className="reveal">{t.reports.kicker}</Kicker>
                <h2 id="reports-title" className={`reveal mt-4 ${h2} text-navy-900`} style={{ ['--i' as string]: 1 }}>
                  {t.reports.title}
                </h2>
              </div>
              <p className="reveal text-lg leading-relaxed text-slate" style={{ ['--i' as string]: 2 }}>
                {t.reports.lead}
              </p>
            </div>

            <div className="mt-14 grid gap-5 lg:grid-cols-[1.5fr_1fr]">
              <figure className="reveal rounded-[22px] bg-white p-5 ring-1 ring-navy-900/[0.08] sm:p-7">
                <HoursByType c={t.reports.chart} />
                <figcaption className="mt-4 text-xs text-slate">{t.mock.example}</figcaption>
              </figure>
              <figure className="reveal flex flex-col rounded-[22px] bg-white p-3 ring-1 ring-navy-900/[0.08] sm:p-4" style={{ ['--i' as string]: 1 }}>
                <p className="px-2 pb-3 pt-1 font-display text-[15px] font-semibold text-navy-900">{t.reports.card.title}</p>
                <div className="text-[1.15em]">
                  <ReportPreview d={t.demo} />
                </div>
                <figcaption className="mt-auto px-2 pt-4 text-xs text-slate">{t.mock.example}</figcaption>
              </figure>
            </div>

            <div className="mt-14">
              <Points items={t.reports.points} cols="md:grid-cols-3" />
            </div>

            <div className="mt-20 rounded-[22px] bg-white px-6 py-8 ring-1 ring-navy-900/[0.08] sm:px-10 sm:py-10">
              <h3 className="font-display text-xl font-semibold tracking-[-0.015em] text-navy-900">{t.more.title}</h3>
              <ul className="mt-6 grid gap-x-10 gap-y-6 sm:grid-cols-2 lg:grid-cols-3">
                {t.more.items.map((f, i) => (
                  <li key={f.t} className="reveal" style={{ ['--i' as string]: i }}>
                    <p className="font-semibold text-navy-900">{f.t}</p>
                    <p className="mt-1 text-[15px] leading-relaxed text-slate">{f.d}</p>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* ── 07 Industries: an editorial mosaic ───────────────────────────── */}
        <section aria-labelledby="who-title" className="bg-white py-24 sm:py-32">
          <div className={container}>
            <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr] lg:items-end lg:gap-16">
              <div>
                <Kicker className="reveal">{t.who.kicker}</Kicker>
                <h2 id="who-title" className={`reveal mt-4 ${h2} text-navy-900`} style={{ ['--i' as string]: 1 }}>
                  {t.who.title}
                </h2>
              </div>
              <p className="reveal text-lg leading-relaxed text-slate" style={{ ['--i' as string]: 2 }}>
                {t.who.lead}
              </p>
            </div>
            <ul className="mt-14 grid gap-3 sm:grid-cols-2 lg:auto-rows-[220px] lg:grid-cols-12 xl:auto-rows-[250px]">
              {industries.map((x, i) => (
                <li key={x.k} className={`reveal group relative overflow-hidden rounded-[18px] ${x.cls}`} style={{ ['--i' as string]: i % 4 }}>
                  <Photo k={x.k} lang={lang} sizes="(min-width: 1024px) 40vw, (min-width: 640px) 50vw, 100vw" tone="bottom" className="absolute inset-0 transition-transform duration-[1.2s] ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:scale-[1.03]" />
                  <p className="absolute bottom-0 left-0 p-4 font-display text-[17px] font-semibold text-white sm:p-5">{x.label}</p>
                </li>
              ))}
            </ul>
            <p className="mt-6 text-[15px] text-slate">{alsoFor.join(' · ')}</p>
          </div>
        </section>

        {/* ── 08 Privacy: a statement, then the principles ─────────────────── */}
        <section id="privacy" aria-labelledby="privacy-title" className="py-24 sm:py-32">
          <div className={container}>
            <Kicker className="reveal">{t.trust.kicker}</Kicker>
            <h2 id="privacy-title" className={`reveal mt-4 max-w-3xl ${h2} text-navy-900`} style={{ ['--i' as string]: 1 }}>
              {t.trust.title}
            </h2>
            <blockquote className="reveal mt-12 max-w-4xl border-l-2 border-accent-500 pl-6 font-display text-[1.55rem] font-medium leading-snug tracking-[-0.015em] text-navy-900/80 sm:pl-8 sm:text-[2rem]" style={{ ['--i' as string]: 2 }}>
              {t.trust.lead}
            </blockquote>
            <div className="mt-16">
              <Points items={t.trust.points} cols="sm:grid-cols-2 lg:grid-cols-3" />
            </div>
          </div>
        </section>

        {/* ── 09 FAQ ─────────────────────────────────────────────────────── */}
        <section id="faq" aria-labelledby="faq-title" className="bg-white py-24 sm:py-32">
          <div className={`${container} grid gap-10 lg:grid-cols-[1fr_1.9fr] lg:gap-20`}>
            <div className="lg:sticky lg:top-24 lg:self-start">
              <Kicker className="reveal">{t.faq.kicker}</Kicker>
              <h2 id="faq-title" className={`reveal mt-4 ${h2} text-navy-900`} style={{ ['--i' as string]: 1 }}>
                {t.faq.title}
              </h2>
            </div>
            <div className="border-b border-navy-900/10">
              {t.faq.items.map((f) => (
                <details key={f.q} className="faq-item group border-t border-navy-900/10">
                  <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-6 py-6 font-display text-[17px] font-semibold tracking-[-0.01em] text-navy-900 transition-colors hover:text-navy-700">
                    {f.q}
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full ring-1 ring-navy-900/15 transition-[transform,background-color] duration-500 group-open:rotate-180 group-open:bg-navy-850 group-open:text-white">
                      <ChevronDown className="h-4 w-4" aria-hidden />
                    </span>
                  </summary>
                  <p className="max-w-2xl pb-7 pr-12 leading-relaxed text-slate">{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ── 10 Get started ──────────────────────────────────────────────── */}
        <section aria-labelledby="cta-title" className="grain relative overflow-hidden bg-navy-900 py-24 text-white sm:py-32">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(60%_70%_at_85%_30%,rgb(20_97_138/0.6),transparent_70%),radial-gradient(40%_50%_at_10%_100%,rgb(244_123_32/0.12),transparent_70%)]" aria-hidden />
          <div className={`${container} relative grid gap-14 lg:grid-cols-[1.25fr_1fr] lg:items-center lg:gap-20`}>
            <div>
              <Kicker light className="reveal">
                {t.cta.kicker}
              </Kicker>
              <h2 id="cta-title" className={`reveal mt-4 ${h2} text-white`} style={{ ['--i' as string]: 1 }}>
                {t.cta.title}
              </h2>
              <p className="reveal mt-5 max-w-xl text-lg leading-relaxed text-navy-100/85" style={{ ['--i' as string]: 2 }}>
                {t.cta.lead}
              </p>
              <div className="reveal mt-9 flex flex-col gap-3 sm:flex-row" style={{ ['--i' as string]: 3 }}>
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
            <ol className="reveal crystal crystal-dark p-6 sm:p-8" style={{ ['--i' as string]: 2 }}>
              {t.how.steps.map((s, i) => (
                <li key={s.t} className={`flex gap-4 ${i ? 'mt-6 border-t border-white/10 pt-6' : ''}`}>
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/10 font-display text-sm font-bold">{i + 1}</span>
                  <div>
                    <p className="font-display font-semibold">{s.t}</p>
                    <p className="mt-1 text-sm leading-relaxed text-navy-100/80">{s.d}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>
      </main>

      {/* ── Footer ───────────────────────────────────────────────────────── */}
      <footer className="bg-navy-950 pb-[max(2rem,env(safe-area-inset-bottom))] pt-16 text-sm text-navy-100/80">
        <div className={`${container} grid gap-12 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr]`}>
          <div>
            <Link href={home} aria-label={t.nav.home} className="inline-block">
              <Logo light className="h-9 w-auto" />
            </Link>
            <p className="mt-5 max-w-sm leading-relaxed">{t.footer.tagline}</p>
            <p className="mt-5">
              {t.footer.by} <span className="font-semibold text-white">Dhisha AI</span> · {t.footer.madeIn}
            </p>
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
        <div className={`${container} mt-14 flex flex-col gap-2 border-t border-white/10 pt-6 text-xs sm:flex-row sm:justify-between`}>
          <p>
            © {new Date().getFullYear()} Dhisha AI. {t.footer.rights}
          </p>
          <Link href={other} hrefLang={otherLang} lang={otherLang} className="inline-flex items-center gap-1.5 hover:text-white">
            <Languages className="h-3.5 w-3.5" aria-hidden /> {t.nav.lang}
          </Link>
        </div>
      </footer>
    </>
  );
}
