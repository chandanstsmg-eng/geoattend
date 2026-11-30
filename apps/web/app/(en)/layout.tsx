import '../globals.css';
import { pageMetadata } from '@/lib/metadata';
import { ConsentBanner } from '@/components/consent';
import { inter, jsFlag, manrope } from '@/lib/fonts';

// Each language has its own root layout so <html lang> is right for screen readers and search engines.
export const metadata = pageMetadata('en');
export { viewport } from '@/lib/metadata';

export default function EnglishLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${manrope.variable} ${inter.variable}`} suppressHydrationWarning>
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
