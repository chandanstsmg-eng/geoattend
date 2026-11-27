import Image from 'next/image';

// Real screens from the TimeSync dashboard, captured from its sample company (every name and figure in them is
// generated sample data). Cropped and optimised from 2x captures; sizes are the files' own.
export const shots = {
  overview: { src: '/product/overview.webp', w: 2000, h: 1083 },
  attendance: { src: '/product/attendance.webp', w: 1600, h: 924 },
  needsAttention: { src: '/product/needs-attention.webp', w: 1600, h: 618 },
  payrollApproval: { src: '/product/payroll-approval.webp', w: 1600, h: 385 },
  payslipBasis: { src: '/product/payslip-basis.webp', w: 1400, h: 252 },
  payslip: { src: '/product/payslip.webp', w: 1100, h: 1358 },
} as const;
export type ShotKey = keyof typeof shots;

/** A real product screen in a thin pane of glass (see .shot in globals.css). */
export function Shot({ k, alt, sizes, className = '', dark = false, priority = false }: { k: ShotKey; alt: string; sizes: string; className?: string; dark?: boolean; priority?: boolean }) {
  const s = shots[k];
  return (
    <div className={`shot ${dark ? 'shot-dark' : ''} ${className}`}>
      <Image src={s.src} alt={alt} width={s.w} height={s.h} sizes={sizes} priority={priority} quality={90} />
    </div>
  );
}
