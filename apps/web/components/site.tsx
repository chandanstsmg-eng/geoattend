import Link from 'next/link';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowRight,
  BellRing,
  Building2,
  CalendarDays,
  CalendarRange,
  Camera,
  Check,
  ChevronDown,
  Clock,
  DatabaseZap,
  Eye,
  Factory,
  FileSpreadsheet,
  GraduationCap,
  HandCoins,
  HardHat,
  History,
  Hotel,
  Languages,
  ListChecks,
  Landmark,
  Lock,
  Mail,
  MapPinned,
  Megaphone,
  Menu,
  MessageCircle,
  Phone,
  Receipt,
  ScrollText,
  ServerCog,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Stethoscope,
  Store,
  Timer,
  Trash2,
  UserCog,
  Users,
  Wallet,
  Warehouse,
  WifiOff,
  X,
  Percent,
  Signal,
} from 'lucide-react';
import { copy, type Lang } from '@/lib/i18n';
import { hasContact, site } from '@/lib/site';
import { DashboardLink } from './dashboard-link';
import { HeroVisual } from './hero-visual';
import { AccuracyDiagram } from './accuracy-diagram';
import { PayslipCard, ReportCard } from './product-visuals';
import { Logo, LogoSymbol } from './logo';

// Icons follow the order of the matching lists in lib/i18n.ts.
const STEP_ICONS = [MapPinned, Users, Wallet];
const ATTENDANCE_ICONS = [MapPinned, Camera, WifiOff, ShieldAlert, Signal, ServerCog];
const LIVE_ICONS = [MapPinned, BellRing, CalendarRange, ListChecks, UserCog];
const PAYROLL_ICONS = [Percent, HandCoins, Landmark, Timer, Receipt, Lock];
const REPORT_ICONS = [Users, CalendarDays, Clock];
const MORE_ICONS = [Clock, CalendarDays, History, Building2, Megaphone, Smartphone];
const WHO_ICONS = [ShieldCheck, HardHat, Factory, Sparkles, Store, Stethoscope, Warehouse, Hotel, GraduationCap];
const TRUST_ICONS = [Clock, Eye, ScrollText, DatabaseZap, History, Trash2];

const btnPrimary =
  'inline-flex min-h-12 items-center justify-center gap-2 rounded-lg bg-accent-600 px-5 py-3 font-semibold text-white shadow-sm transition-colors hover:bg-accent-700';
const btnGhost =
  'inline-flex min-h-12 items-center justify-center gap-2 rounded-lg bg-white px-5 py-3 font-semibold text-navy-900 ring-1 ring-inset ring-gray-300 transition-colors hover:bg-navy-50';
const btnOnDark =
  'inline-flex min-h-12 items-center justify-center gap-2 rounded-lg px-5 py-3 font-semibold text-white ring-1 ring-inset ring-white/40 transition-colors hover:bg-white/10';

function Section({ id, className = '', labelledBy, children }: { id?: string; className?: string; labelledBy?: string; children: React.ReactNode }) {
  return (
    <section id={id} aria-labelledby={labelledBy} className={`px-4 py-16 sm:px-6 sm:py-24 ${className}`}>
      <div className="mx-auto max-w-6xl">{children}</div>
    </section>
  );
}

function H2({ id, children, light, className = '' }: { id?: string; children: React.ReactNode; light?: boolean; className?: string }) {
  return (
    <h2 id={id} className={`max-w-3xl text-3xl font-bold tracking-tight text-balance sm:text-4xl ${light ? 'text-white' : 'text-navy-900'} ${className}`}>
      {children}
    </h2>
  );
}

/** Small label above a section heading. */
function Kicker({ children, light }: { children: React.ReactNode; light?: boolean }) {
  return (
    <p className={`mb-3 inline-flex items-center gap-2 text-sm font-semibold ${light ? 'text-accent-400' : 'text-accent-700'}`}>
      <span className={`h-1.5 w-6 rounded-full ${light ? 'bg-accent-400' : 'bg-accent-500'}`} aria-hidden />
      {children}
    </p>
  );
}

function IconBadge({ Icon, light }: { Icon: LucideIcon; light?: boolean }) {
  return (
    <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${light ? 'bg-white/10 text-accent-400' : 'bg-navy-50 text-navy-800'}`} aria-hidden>
      <Icon className="h-5 w-5" />
    </span>
  );
}

/** A list of short points with icons: title + one sentence each. */
function PointList({ items, icons, light, cols = 'sm:grid-cols-2' }: { items: { t: string; d: string }[]; icons: LucideIcon[]; light?: boolean; cols?: string }) {
  return (
    <ul className={`grid gap-x-8 gap-y-7 ${cols}`}>
      {items.map((p, i) => (
        <li key={p.t} className="flex gap-4">
          <IconBadge Icon={icons[i]} light={light} />
          <div>
            <h3 className={`font-semibold ${light ? 'text-white' : 'text-navy-900'}`}>{p.t}</h3>
            <p className={`mt-1 text-[15px] leading-relaxed ${light ? 'text-navy-100' : 'text-gray-600'}`}>{p.d}</p>
          </div>
        </li>
      ))}
    </ul>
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

  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:text-navy-900">
        {t.nav.skip}
      </a>

      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-gray-200/80 bg-canvas/95 pt-[env(safe-area-inset-top)] backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-6">
          <Link href={home} aria-label={t.nav.home} className="shrink-0">
            <Logo className="h-9 w-auto" />
          </Link>
          <nav className="hidden items-center gap-5 text-sm text-gray-700 lg:flex" aria-label={t.nav.sections}>
            {navLinks.map(([href, label]) => (
              <a key={href} href={href} className="whitespace-nowrap hover:text-navy-900">
                {label}
              </a>
            ))}
          </nav>
          <div className="ml-auto hidden items-center gap-1.5 lg:flex">
            <Link href={other} hrefLang={otherLang} lang={otherLang} className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-2 text-sm text-gray-700 hover:bg-white">
              <Languages className="h-4 w-4" aria-hidden /> {t.nav.lang}
            </Link>
            <DashboardLink className="whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium text-navy-900 hover:bg-white">{t.nav.login}</DashboardLink>
            <DashboardLink path="/signup" className="whitespace-nowrap rounded-lg bg-navy-800 px-4 py-2 text-sm font-semibold text-white hover:bg-navy-900">
              {t.nav.demo}
            </DashboardLink>
          </div>

          {/* Phone menu: no JavaScript needed */}
          <details className="group ml-auto lg:hidden">
            <summary className="flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-md text-navy-900" aria-label={t.nav.menu}>
              <Menu className="h-6 w-6 group-open:hidden" aria-hidden />
              <X className="hidden h-6 w-6 group-open:block" aria-hidden />
            </summary>
            <div className="absolute inset-x-0 top-full border-b border-gray-200 bg-canvas px-4 pb-5 pt-2 shadow-lg">
              <nav className="flex flex-col text-base" aria-label={t.nav.sections}>
                {navLinks.map(([href, label]) => (
                  <a key={href} href={href} className="border-b border-gray-200/70 py-3 text-gray-800">
                    {label}
                  </a>
                ))}
                <Link href={other} hrefLang={otherLang} lang={otherLang} className="flex items-center gap-2 py-3 text-gray-800">
                  <Languages className="h-4 w-4" aria-hidden /> {t.nav.lang}
                </Link>
              </nav>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <DashboardLink className={btnGhost}>{t.nav.login}</DashboardLink>
                <DashboardLink path="/signup" className={btnPrimary}>
                  {t.nav.demo}
                </DashboardLink>
              </div>
            </div>
          </details>
        </div>
      </header>

      <main id="main">
        {/* Hero */}
        <section aria-labelledby="hero-title" className="bg-dots overflow-hidden px-4 pb-16 pt-10 sm:px-6 sm:pt-16 lg:pb-24">
          <div className="mx-auto grid max-w-6xl items-center gap-12 lg:grid-cols-[1fr_1.08fr] lg:gap-14">
            <div>
              <p className="inline-flex items-center gap-2 rounded-full bg-white px-3 py-1.5 text-sm font-medium text-navy-800 shadow-sm ring-1 ring-gray-200">
                <LogoSymbol className="h-4 w-4" />
                {t.hero.badge}
              </p>
              <h1 id="hero-title" className="mt-6 text-4xl font-extrabold tracking-tight text-balance text-navy-900 sm:text-5xl lg:text-[3.6rem] lg:leading-[1.05]">
                {t.hero.title1} <span className="text-accent-600">{t.hero.titleMark}</span>
              </h1>
              <p className="mt-6 max-w-xl text-lg leading-relaxed text-gray-700">{t.hero.lead}</p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <DashboardLink path="/signup" className={btnPrimary}>
                  {t.hero.primary} <ArrowRight className="h-4 w-4" aria-hidden />
                </DashboardLink>
                <a href="#how" className={btnGhost}>
                  {t.hero.secondary}
                </a>
              </div>
              <ul className="mt-8 flex flex-col gap-2.5 text-sm text-gray-700 sm:flex-row sm:flex-wrap sm:gap-x-6">
                {t.hero.points.map((p) => (
                  <li key={p} className="flex items-center gap-2">
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700" aria-hidden>
                      <Check className="h-3.5 w-3.5" strokeWidth={3} />
                    </span>
                    {p}
                  </li>
                ))}
              </ul>
            </div>
            <HeroVisual m={t.mock} />
          </div>
        </section>

        {/* Who it's for */}
        <section aria-labelledby="who-title" className="border-y border-gray-200 bg-white px-4 py-12 sm:px-6">
          <div className="mx-auto max-w-6xl">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
              <h2 id="who-title" className="text-lg font-bold text-navy-900">
                {t.who.title}
              </h2>
              <p className="text-gray-600">{t.who.lead}</p>
            </div>
            <ul className="mt-6 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
              {t.who.items.map((w, i) => {
                const Icon = WHO_ICONS[i];
                return (
                  <li key={w} className="flex items-center gap-2.5 rounded-lg bg-canvas px-3 py-2.5 text-sm font-medium text-navy-900">
                    <Icon className="h-4 w-4 shrink-0 text-accent-600" aria-hidden />
                    {w}
                  </li>
                );
              })}
            </ul>
          </div>
        </section>

        {/* How it works */}
        <Section id="how" labelledBy="how-title">
          <Kicker>{t.how.kicker}</Kicker>
          <H2 id="how-title">{t.how.title}</H2>
          <ol className="relative mt-12 grid gap-6 md:grid-cols-3">
            {t.how.steps.map((s, i) => {
              const Icon = STEP_ICONS[i];
              return (
                <li key={s.t} className="relative rounded-xl bg-white p-6 shadow-sm ring-1 ring-gray-200">
                  <div className="flex items-center justify-between">
                    <span className="flex h-11 w-11 items-center justify-center rounded-full bg-navy-800 text-lg font-bold text-white">{i + 1}</span>
                    <Icon className="h-6 w-6 text-accent-600" aria-hidden />
                  </div>
                  <h3 className="mt-5 text-xl font-semibold text-navy-900">{s.t}</h3>
                  <p className="mt-2 leading-relaxed text-gray-600">{s.d}</p>
                </li>
              );
            })}
          </ol>
        </Section>

        {/* Attendance with proof */}
        <Section id="attendance" labelledBy="attendance-title" className="border-t border-gray-200 bg-white">
          <div className="grid items-start gap-12 lg:grid-cols-[1.05fr_1fr] lg:gap-16">
            <div>
              <Kicker>{t.attendance.kicker}</Kicker>
              <H2 id="attendance-title">{t.attendance.title}</H2>
              <p className="mt-4 text-lg leading-relaxed text-gray-700">{t.attendance.lead}</p>
              <div className="mt-10">
                <PointList items={t.attendance.points} icons={ATTENDANCE_ICONS} />
              </div>
            </div>
            <div className="lg:sticky lg:top-24">
              <AccuracyDiagram legend={t.attendance.legend} />
            </div>
          </div>
        </Section>

        {/* Live map and approvals: dark band */}
        <Section labelledBy="live-title" className="bg-dots-light bg-navy-900">
          <div className="grid gap-10 lg:grid-cols-[1fr_1.6fr] lg:gap-16">
            <div>
              <Kicker light>{t.live.kicker}</Kicker>
              <H2 id="live-title" light>
                {t.live.title}
              </H2>
              <p className="mt-4 text-lg leading-relaxed text-navy-100">{t.live.lead}</p>
            </div>
            <PointList items={t.live.points} icons={LIVE_ICONS} light />
          </div>
        </Section>

        {/* Payroll */}
        <Section id="payroll" labelledBy="payroll-title">
          <div className="grid items-center gap-12 lg:grid-cols-[1fr_1.1fr] lg:gap-16">
            <div className="order-2 lg:order-1">
              <PayslipCard s={t.payroll.slip} lang={lang} />
            </div>
            <div className="order-1 lg:order-2">
              <Kicker>{t.payroll.kicker}</Kicker>
              <H2 id="payroll-title">{t.payroll.title}</H2>
              <p className="mt-4 text-lg leading-relaxed text-gray-700">{t.payroll.lead}</p>
              <div className="mt-10">
                <PointList items={t.payroll.points} icons={PAYROLL_ICONS} cols="" />
              </div>
            </div>
          </div>
        </Section>

        {/* Reports, contract and in-house staff */}
        <Section id="reports" labelledBy="reports-title" className="border-t border-gray-200 bg-white">
          <div className="grid items-center gap-12 lg:grid-cols-[1.1fr_1fr] lg:gap-16">
            <div>
              <Kicker>{t.reports.kicker}</Kicker>
              <H2 id="reports-title">{t.reports.title}</H2>
              <p className="mt-4 text-lg leading-relaxed text-gray-700">{t.reports.lead}</p>
              <div className="mt-10">
                <PointList items={t.reports.points} icons={REPORT_ICONS} cols="" />
              </div>
            </div>
            <ReportCard c={t.reports.card} example={t.mock.example} />
          </div>
        </Section>

        {/* Everything around it */}
        <Section labelledBy="more-title" className="border-t border-gray-200">
          <H2 id="more-title">{t.more.title}</H2>
          <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {t.more.items.map((f, i) => {
              const Icon = MORE_ICONS[i];
              return (
                <li key={f.t} className="rounded-xl bg-white p-5 shadow-sm ring-1 ring-gray-200">
                  <h3 className="flex items-center gap-2.5 font-semibold text-navy-900">
                    <Icon className="h-5 w-5 shrink-0 text-accent-600" aria-hidden />
                    {f.t}
                  </h3>
                  <p className="mt-2 text-[15px] leading-relaxed text-gray-600">{f.d}</p>
                </li>
              );
            })}
          </ul>
        </Section>

        {/* Privacy and trust */}
        <Section id="privacy" labelledBy="privacy-title" className="border-t border-gray-200 bg-white">
          <div className="grid gap-10 lg:grid-cols-[1fr_2fr] lg:gap-16">
            <div>
              <Kicker>{t.trust.kicker}</Kicker>
              <H2 id="privacy-title">{t.trust.title}</H2>
              <p className="mt-4 text-lg leading-relaxed text-gray-700">{t.trust.lead}</p>
            </div>
            <PointList items={t.trust.points} icons={TRUST_ICONS} />
          </div>
        </Section>

        {/* FAQ */}
        <Section id="faq" labelledBy="faq-title" className="border-t border-gray-200">
          <div className="grid gap-8 lg:grid-cols-[1fr_2fr] lg:gap-16">
            <H2 id="faq-title">{t.faq.title}</H2>
            <div className="divide-y divide-gray-200 border-y border-gray-200">
              {t.faq.items.map((f) => (
                <details key={f.q} className="group">
                  <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-4 py-5 font-semibold text-navy-900">
                    {f.q}
                    <ChevronDown className="h-5 w-5 shrink-0 text-gray-500 transition-transform group-open:rotate-180" aria-hidden />
                  </summary>
                  <p className="-mt-1 max-w-2xl pb-5 leading-relaxed text-gray-700">{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </Section>

        {/* Closing call to action */}
        <section aria-labelledby="cta-title" className="px-4 pb-16 sm:px-6 sm:pb-24">
          <div className="bg-dots-light relative mx-auto max-w-6xl overflow-hidden rounded-2xl bg-navy-800 px-6 py-12 sm:px-12 sm:py-16">
            <LogoSymbol light className="pointer-events-none absolute -right-10 -top-6 h-64 w-64 opacity-10" />
            <div className="relative flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <H2 id="cta-title" light>
                  {t.cta.title}
                </H2>
                <p className="mt-4 max-w-xl text-lg text-navy-100">{t.cta.lead}</p>
              </div>
              <div className="flex shrink-0 flex-col gap-3 sm:flex-row">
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
        </section>
      </main>

      {/* Footer */}
      <footer className="bg-navy-950 px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-14 text-sm text-navy-100 sm:px-6">
        <div className="mx-auto grid max-w-6xl gap-10 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr]">
          <div>
            <Link href={home} aria-label={t.nav.home} className="inline-block">
              <Logo light className="h-9 w-auto" />
            </Link>
            <p className="mt-4 max-w-sm leading-relaxed">{t.footer.tagline}</p>
            <p className="mt-4">
              {t.footer.by} <span className="font-semibold text-white">Dhisha AI</span> · {t.footer.madeIn}
            </p>
          </div>
          <div>
            <h2 className="font-semibold text-white">{t.footer.product}</h2>
            <ul className="mt-3 space-y-2">
              {navLinks.map(([href, label]) => (
                <li key={href}>
                  <a href={href} className="hover:text-white">
                    {label}
                  </a>
                </li>
              ))}
              <li>
                <DashboardLink className="hover:text-white">{t.nav.login}</DashboardLink>
              </li>
              <li>
                <DashboardLink path="/signup" className="hover:text-white">
                  {t.nav.demo}
                </DashboardLink>
              </li>
            </ul>
          </div>
          {hasContact && (
            <div>
              <h2 className="font-semibold text-white">{t.footer.contact}</h2>
              <ul className="mt-3 space-y-2">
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
        <div className="mx-auto mt-12 flex max-w-6xl flex-col gap-2 border-t border-white/10 pt-6 text-xs sm:flex-row sm:justify-between">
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
