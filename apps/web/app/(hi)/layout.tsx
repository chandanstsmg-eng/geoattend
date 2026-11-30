import '../globals.css';
import { pageMetadata } from '@/lib/metadata';
import { ConsentBanner } from '@/components/consent';
import { inter, jsFlag, manrope, notoDeva } from '@/lib/fonts';

export const metadata = pageMetadata('hi');
export { viewport } from '@/lib/metadata';

export default function HindiLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="hi" className={`${manrope.variable} ${inter.variable} ${notoDeva.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: jsFlag }} />
      </head>
      <body className="min-h-dvh antialiased">
        {children}
        <ConsentBanner />
      </body>
    </html>
  );
}
