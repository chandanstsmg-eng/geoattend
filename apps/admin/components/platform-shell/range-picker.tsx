'use client';
import { useState } from 'react';
import { CalendarRange, ChevronDown } from 'lucide-react';
import { customRangeError, istToday, PRESET_RANGES, RANGE_LABEL } from '@/lib/platform-shell';
import { cx } from '@/components/ui';
import { Popover } from './popover';
import { usePlatformRange } from './range-context';

const SHORT: Record<string, string> = { '7d': '7D', '30d': '30D', '90d': '90D', '6m': '6M', '12m': '12M' };

/** The global date range: preset segments plus a custom from/to, kept in the range context. */
export function RangePicker({ className }: { className?: string }) {
  const r = usePlatformRange();
  const [open, setOpen] = useState(false);
  const today = istToday(new Date());
  const [from, setFrom] = useState(r.from ?? '');
  const [to, setTo] = useState(r.to ?? today);
  const err = from || to ? customRangeError(from, to) : null;

  return (
    <div className={cx('flex items-center', className)}>
      <div role="group" aria-label="Date range" className="relative flex h-9 items-center rounded-lg bg-gray-100/80 p-0.5 text-[12px] font-semibold">
        {PRESET_RANGES.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={r.range === k}
            title={`Last ${RANGE_LABEL[k]}`}
            onClick={() => r.setRange(k)}
            className={cx('h-8 rounded-md px-2.5 tracking-wide transition-[background-color,color,box-shadow] duration-150', r.range === k ? 'bg-white text-ps-ink-800 shadow-ps-raised' : 'text-ps-muted hover:text-ps-ink-800')}
          >
            <span aria-hidden>{SHORT[k]}</span>
            <span className="sr-only">Last {RANGE_LABEL[k]}</span>
          </button>
        ))}
        <Popover
          open={open}
          onOpenChange={(o) => {
            if (o) {
              setFrom(r.from ?? '');
              setTo(r.to ?? today);
            }
            setOpen(o);
          }}
          label="Custom date range"
          width={300}
          triggerClassName={cx(
            'inline-flex h-8 items-center gap-1 rounded-md px-2 transition-[background-color,color,box-shadow] duration-150',
            r.range === 'custom' ? 'bg-white text-ps-ink-800 shadow-ps-raised' : 'text-ps-muted hover:text-ps-ink-800',
          )}
          trigger={
            <>
              <CalendarRange className="h-3.5 w-3.5" aria-hidden />
              <span className={r.range === 'custom' ? 'max-w-40 truncate' : 'sr-only sm:not-sr-only'}>{r.range === 'custom' ? r.label : 'Custom'}</span>
              <ChevronDown className="h-3 w-3 opacity-60" aria-hidden />
            </>
          }
        >
          {(close) => (
            <form
              className="space-y-3 p-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (customRangeError(from, to)) return;
                r.setRange('custom', from, to);
                close();
              }}
            >
              <div className="text-[13px] font-semibold text-ps-ink-800">Custom range</div>
              <div className="grid grid-cols-2 gap-2">
                <label className="block text-xs font-medium text-ps-muted">
                  From
                  <input type="date" required value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} className="mt-1 h-9 w-full rounded-md border border-gray-300 bg-white px-2 text-[13px] text-ps-text" />
                </label>
                <label className="block text-xs font-medium text-ps-muted">
                  To
                  <input type="date" required value={to} min={from || undefined} max={today} onChange={(e) => setTo(e.target.value)} className="mt-1 h-9 w-full rounded-md border border-gray-300 bg-white px-2 text-[13px] text-ps-text" />
                </label>
              </div>
              <p className={cx('text-xs', err && from && to ? 'text-ps-danger-ink' : 'text-ps-muted')} aria-live="polite">
                {err && from && to ? err : 'Up to 3 years. Days are counted in India time.'}
              </p>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={close} className="h-8 rounded-md px-3 text-[13px] font-medium text-ps-muted hover:bg-gray-100 hover:text-ps-text">
                  Cancel
                </button>
                <button type="submit" disabled={!!customRangeError(from, to)} className="h-8 rounded-md bg-ps-blue-600 px-3 text-[13px] font-semibold text-white shadow-ps-raised hover:bg-ps-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
                  Apply
                </button>
              </div>
            </form>
          )}
        </Popover>
      </div>
    </div>
  );
}
