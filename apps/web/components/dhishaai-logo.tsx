/**
 * Dhishaai, the company behind TimeSync. The artwork has navy lettering, so on a dark background it sits on a
 * white card (`onDark`). Source file: brand/dhishaai-logo-original.png (1280×376); this is a 640-wide copy.
 */
export function DhishaaiLogo({ className = '', onDark = false }: { className?: string; onDark?: boolean }) {
  const img = (
    // A plain <img>: the site is static and the file is small; width/height keep the layout from shifting.
    // eslint-disable-next-line @next/next/no-img-element
    <img src="/brand/dhishaai-logo.png" alt="Dhishaai" width={640} height={188} decoding="async" className={onDark ? 'h-full w-auto' : className} />
  );
  if (!onDark) return img;
  return <span className={`inline-flex items-center rounded-lg bg-white px-3 py-2 shadow-sm ${className}`}>{img}</span>;
}
