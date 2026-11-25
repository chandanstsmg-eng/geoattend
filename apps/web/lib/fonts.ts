import { Inter, Manrope, Noto_Sans_Devanagari } from 'next/font/google';

// Self-hosted at build time by next/font: no request leaves the site, so the strict CSP stays as it is.
export const manrope = Manrope({ subsets: ['latin'], weight: ['500', '600', '700', '800'], variable: '--font-manrope', display: 'swap' });
export const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
// Hindi page only: Manrope and Inter have no Devanagari.
export const notoDeva = Noto_Sans_Devanagari({ subsets: ['devanagari'], weight: ['400', '500', '600', '700'], variable: '--font-noto-deva', display: 'swap' });

/** Runs before first paint: marks that scripts run, so reveal animations never hide content when they do not. */
export const jsFlag = "document.documentElement.classList.add('js')";
