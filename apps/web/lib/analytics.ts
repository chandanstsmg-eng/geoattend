// Visit counting for the public site. NEXT_PUBLIC_ANALYTICS (repository .env, read at build time):
//   vercel (default): Vercel Web Analytics, loaded only after the visitor agrees (components/consent.tsx).
//                     Turn on "Web Analytics" in the Vercel project, or the script is simply not found.
//   off:              no analytics and no consent panel.
export const analytics: 'vercel' | 'off' = process.env.NEXT_PUBLIC_ANALYTICS === 'off' ? 'off' : 'vercel';
