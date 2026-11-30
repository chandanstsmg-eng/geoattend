'use client';
/** CSV exports (/exports/*.csv) for the global range, from one menu. */
import { useState } from 'react';
import { Download } from 'lucide-react';
import { Menu } from '@/components/ui';
import { toast } from '@/components/toast';
import { errorMessage } from '@/lib/platform-api';
import { downloadPlatformCsv, EXPORTS, type ExportKey } from '@/lib/platform-insights';
import { useRangeValue } from './hooks';

export default function ExportMenu() {
  const { value: range, label } = useRangeValue();
  const [busy, setBusy] = useState<ExportKey | null>(null);
  const run = async (key: ExportKey) => {
    setBusy(key);
    try {
      const name = await downloadPlatformCsv(key, range);
      toast(`Downloaded ${name}`);
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };
  return (
    <Menu
      label="Export CSV"
      width={272}
      triggerClassName="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ps-line bg-ps-surface px-3 text-sm font-medium text-ps-text shadow-ps-raised hover:bg-ps-sunken"
      trigger={
        <>
          <Download className="h-4 w-4" aria-hidden /> {busy ? 'Preparing…' : 'Export'}
        </>
      }
      items={[
        { heading: `CSV · ${label}` },
        ...EXPORTS.map((e) => ({
          label: (
            <span className="block">
              <span className="block font-medium">{e.label}</span>
              <span className="block text-[11px] text-gray-500">{e.hint}</span>
            </span>
          ),
          disabled: busy !== null,
          onSelect: () => void run(e.key),
        })),
      ]}
    />
  );
}
