import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';
import type { NextConfig } from 'next';

// One .env at the repository root serves every app.
dotenv.config({ path: path.resolve(process.cwd(), '../../.env'), quiet: true });

const isDev = process.env.NODE_ENV !== 'production';
// Canonical links, the sitemap and sign-in links are fixed at build time: a release must not fall back to localhost.
if (process.env.GEOATTEND_RELEASE === 'true') {
  for (const k of ['NEXT_PUBLIC_SITE_URL', 'NEXT_PUBLIC_DASHBOARD_URL']) {
    if (!process.env[k]?.startsWith('https://')) throw new Error(`${k} must be an https:// address for a release build.`);
  }
}

// The public site loads nothing from other origins.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' ${isDev ? "'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? ' ws: http://localhost:*' : ''}`,
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

// Dev only: allow opening the site from a phone on the same Wi-Fi.
const lanAddresses = Object.values(os.networkInterfaces())
  .flat()
  .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === 'IPv4' && !i.internal)
  .map((i) => i.address);

const nextConfig: NextConfig = {
  allowedDevOrigins: lanAddresses,
  // Browser-safe values only. Empty values fall back to sensible defaults in lib/site.ts.
  env: {
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL ?? '',
    NEXT_PUBLIC_DASHBOARD_URL: process.env.NEXT_PUBLIC_DASHBOARD_URL ?? '',
    NEXT_PUBLIC_CONTACT_PHONE: process.env.NEXT_PUBLIC_CONTACT_PHONE ?? '',
    NEXT_PUBLIC_CONTACT_EMAIL: process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? '',
    NEXT_PUBLIC_CONTACT_WHATSAPP: process.env.NEXT_PUBLIC_CONTACT_WHATSAPP ?? '',
    NEXT_PUBLIC_ANALYTICS: process.env.NEXT_PUBLIC_ANALYTICS ?? '',
  },
  // One 404 page for both root layouts (app/global-not-found.tsx).
  experimental: { globalNotFound: true },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          { key: 'X-Frame-Options', value: 'DENY' },
          // HTTPS only once deployed (browsers ignore it over plain http, but local dev stays http).
          ...(process.env.NODE_ENV === 'production' ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }] : []),
        ],
      },
    ];
  },
  poweredByHeader: false,
};

export default nextConfig;
