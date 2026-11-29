import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';
import type { NextConfig } from 'next';

// One .env at the repository root serves the API and the dashboard.
dotenv.config({ path: path.resolve(process.cwd(), '../../.env'), quiet: true });

// Rewrites and the content security policy are fixed at build time, so a release build must be told
// its real addresses; it stops here rather than ship with a localhost default.
const release = process.env.GEOATTEND_RELEASE === 'true';
if (release && !process.env.API_INTERNAL_URL) throw new Error('API_INTERNAL_URL is required for a release build.');
if (release && !process.env.PHOTO_ORIGIN?.startsWith('https://')) throw new Error('PHOTO_ORIGIN (the https:// origin of the photo bucket) is required for a release build.');
const apiUrl = process.env.API_INTERNAL_URL || 'http://localhost:4400';
const photoOrigin = process.env.PHOTO_ORIGIN ?? '';
const isDev = process.env.NODE_ENV !== 'production';

const google = 'https://maps.googleapis.com https://maps.gstatic.com https://*.googleapis.com https://*.gstatic.com https://*.google.com';
// Razorpay Checkout on /billing (checkout.js, its iframe on api.razorpay.com, its telemetry on lumberjack), only when the
// server takes payments through Razorpay. With PAYMENT_GATEWAY=mock or none, nothing from Razorpay is allowed to load.
const razorpay = (process.env.PAYMENT_GATEWAY ?? '').toLowerCase() === 'razorpay';
const rzpScript = razorpay ? ' https://checkout.razorpay.com' : '';
const rzpFrame = razorpay ? 'https://api.razorpay.com https://checkout.razorpay.com' : '';
const rzpConnect = razorpay ? ' https://api.razorpay.com https://lumberjack.razorpay.com' : '';
const rzpImg = razorpay ? ' https://*.razorpay.com' : '';
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' ${isDev ? "'unsafe-eval'" : ''} ${google}${rzpScript}`,
  `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`,
  `img-src 'self' data: blob: ${google} ${photoOrigin}${rzpImg}`,
  `font-src 'self' data: https://fonts.gstatic.com`,
  `connect-src 'self' ${google}${rzpConnect}${isDev ? ' ws: http://localhost:*' : ''}`,
  ...(rzpFrame ? [`frame-src ${rzpFrame}`] : []),
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

// Dev only: allow opening the dashboard via this machine's own private-network IPs
// (e.g. http://192.168.1.20:3400 from a phone or another PC on the same Wi-Fi).
const lanAddresses = Object.values(os.networkInterfaces())
  .flat()
  .filter((i): i is os.NetworkInterfaceInfo => !!i && i.family === 'IPv4' && !i.internal)
  .map((i) => i.address);

const nextConfig: NextConfig = {
  transpilePackages: ['@geoattend/shared'],
  allowedDevOrigins: lanAddresses,
  // Expose only browser-safe values. The Maps key is a referrer-restricted browser key.
  env: {
    NEXT_PUBLIC_GOOGLE_MAPS_API_KEY: process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY ?? '',
    NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID: process.env.NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID ?? '',
  },
  // The browser only ever talks to this origin; /api is proxied to the API server,
  // so auth cookies stay first-party (SameSite=Strict) and CORS is not needed.
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${apiUrl}/api/:path*` },
      { source: '/health', destination: `${apiUrl}/health` },
    ];
  },
  // "Messages" was renamed "Announcements"; old links and bookmarks keep working.
  async redirects() {
    return [{ source: '/messages', destination: '/announcements', permanent: false }];
  },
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
  compress: false, // keeps the proxied Server-Sent Events stream unbuffered
  poweredByHeader: false,
};

export default nextConfig;
