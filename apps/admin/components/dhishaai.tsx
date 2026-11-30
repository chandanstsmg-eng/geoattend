/**
 * Dhishaai, the company behind TimeSync (brand/dhishaai-logo-original.png; this is a 640×188 copy).
 * Navy lettering on a transparent background: use it on white or light grey only.
 */
export function DhishaaiLogo({ className = 'h-6 w-auto' }: { className?: string }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src="/brand/dhishaai-logo.png" alt="Dhishaai" width={640} height={188} decoding="async" className={className} />;
}

/** "TimeSync is a product of Dhishaai", for the platform console and its sign-in page. */
export function ProductOfDhishaai({ className = '' }: { className?: string }) {
  return (
    <p className={`flex items-center justify-center gap-2 text-xs text-gray-500 ${className}`}>
      <span>TimeSync is a product of</span>
      <DhishaaiLogo className="h-7 w-auto" />
    </p>
  );
}
