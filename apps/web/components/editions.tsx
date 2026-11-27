import { ArrowRight, Check, MessageCircle, Minus } from 'lucide-react';
import type { Copy } from '@/lib/i18n';
import { DashboardLink } from './dashboard-link';

const btnBase = 'btn inline-flex min-h-11 w-full items-center justify-center gap-2 whitespace-nowrap rounded-full px-4 py-2.5 text-sm font-semibold';
const btnSolid = `${btnBase} bg-accent-600 text-white shadow-[0_10px_24px_-14px_rgb(186_87_0/0.9)] hover:bg-accent-700`;
const btnLine = `${btnBase} text-navy-900 ring-1 ring-inset ring-navy-900/15 hover:bg-white hover:ring-navy-900/30`;

/**
 * The three editions as one comparison, not three cards: a single table with hairline rules, the Enterprise
 * column raised as a slab of glass. Phones get one compact block per edition instead of a squeezed table.
 * Limits and modules mirror the editions defined in apps/api (migration 032). Self sign-up starts on Starter.
 */
export function Editions({ c, talkHref }: { c: Copy['editions']; talkHref: string }) {
  const limit = (n: number) => (n ? `${c.upTo} ${n}` : c.noLimit);
  const cta = (i: number) => {
    const top = i === c.items.length - 1;
    if (i === 0 || !talkHref)
      return (
        <DashboardLink path="/signup" className={top ? btnSolid : btnLine}>
          {i === 0 ? c.trial : c.upgrade} <ArrowRight className="h-4 w-4" aria-hidden />
        </DashboardLink>
      );
    return (
      <a href={talkHref} className={top ? btnSolid : btnLine}>
        <MessageCircle className="h-4 w-4" aria-hidden /> {c.talk}
      </a>
    );
  };
  const mark = (on: boolean) =>
    on ? (
      <>
        <Check className="mx-auto h-[18px] w-[18px] text-teal-600" strokeWidth={2.5} aria-hidden />
        <span className="sr-only">{c.included}</span>
      </>
    ) : (
      <>
        <Minus className="mx-auto h-4 w-4 text-navy-900/20" aria-hidden />
        <span className="sr-only">{c.notIncluded}</span>
      </>
    );

  let lastGroup = -1;
  return (
    <>
      {/* ── Wide screens: one table ── */}
      <div className="relative hidden md:block">
        <div className="slab pointer-events-none absolute -bottom-4 -top-4 left-[73%] w-[27%] rounded-[22px]" aria-hidden />
        <table className="relative w-full table-fixed border-collapse text-[15px]">
          <colgroup>
            <col className="w-[28%]" />
            <col className="w-[22.5%]" />
            <col className="w-[22.5%]" />
            <col className="w-[27%]" />
          </colgroup>
          <thead>
            <tr className="align-top">
              <td />
              {c.items.map((e, i) => (
                <th key={e.name} scope="col" className="px-5 pb-5 pt-3 text-left font-normal lg:px-7">
                  <div className="flex items-center gap-2">
                    <span className="font-display text-[1.45rem] font-semibold tracking-[-0.02em] text-navy-900">{e.name}</span>
                    {i === c.items.length - 1 && <span className="rounded-full bg-accent-50 px-2 py-0.5 text-[11px] font-semibold text-accent-700 ring-1 ring-accent-100">{c.complete}</span>}
                  </div>
                  <p className="mt-1.5 min-h-[2.8em] text-sm leading-snug text-slate">{e.fit}</p>
                  <dl className="mt-4 space-y-1 text-sm">
                    <div className="flex justify-between gap-2 border-t border-navy-900/[0.08] pt-2">
                      <dt className="text-slate">{c.employees}</dt>
                      <dd className="font-semibold tabular-nums text-navy-900">{limit(e.employees)}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate">{c.supervisors}</dt>
                      <dd className="font-semibold tabular-nums text-navy-900">{limit(e.supervisors)}</dd>
                    </div>
                  </dl>
                  <div className="mt-5">{cta(i)}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {c.rows.map(([label, g, ...on]) => {
              const head = g !== lastGroup;
              lastGroup = g;
              // A group starts with a darker rule and its name in small capitals above the first feature.
              return (
                <tr key={label} className={`border-t ${head ? 'border-navy-900/20' : 'border-navy-900/[0.07]'}`}>
                  <th scope="row" className="py-2.5 pr-4 text-left font-normal text-navy-900/85">
                    {head && <span className="mb-0.5 block text-[10.5px] font-semibold uppercase tracking-[0.1em] text-navy-900/45">{c.groups[g]}</span>}
                    {label}
                  </th>
                  {on.map((v, i) => (
                    <td key={i} className={`text-center ${head ? 'pb-2.5 pt-6' : 'py-2.5'}`}>
                      {mark(v)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* ── Phones: one block per edition ── */}
      <ol className="space-y-4 md:hidden">
        {c.items.map((e, i) => {
          const top = i === c.items.length - 1;
          const has = c.rows.filter((r) => r[2 + i]);
          const prev = i ? c.rows.filter((r) => r[2 + i - 1]).length : 0;
          return (
            <li key={e.name} className={`rounded-[20px] p-5 ${top ? 'slab' : 'bg-white/60 ring-1 ring-navy-900/[0.07]'}`}>
              <div className="flex items-center gap-2">
                <h3 className="font-display text-xl font-semibold tracking-[-0.02em] text-navy-900">{e.name}</h3>
                {top && <span className="rounded-full bg-accent-50 px-2 py-0.5 text-[11px] font-semibold text-accent-700 ring-1 ring-accent-100">{c.complete}</span>}
              </div>
              <p className="mt-1 text-sm text-slate">{e.fit}</p>
              <p className="mt-3 text-sm font-semibold tabular-nums text-navy-900">
                {c.employees}: {limit(e.employees)} · {c.supervisors}: {limit(e.supervisors)}
              </p>
              <ul className="mt-3 space-y-1.5 border-t border-navy-900/[0.08] pt-3 text-[14.5px] text-navy-900/85">
                {/* Each edition lists what it adds over the one before. */}
                {i > 0 && <li className="text-xs font-semibold uppercase tracking-[0.08em] text-navy-900/45">{c.items[i - 1]!.name} +</li>}
                {has.slice(prev).map((r) => (
                  <li key={r[0]} className="flex gap-2">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-teal-600" strokeWidth={2.5} aria-hidden />
                    {r[0]}
                  </li>
                ))}
              </ul>
              <div className="mt-4">{cta(i)}</div>
            </li>
          );
        })}
      </ol>
    </>
  );
}
