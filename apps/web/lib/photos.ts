// Every photograph on the site, in one place. Files live in public/photos as WebP, prepared by
// scripts/prepare-photos.mjs (crop, resize, compress) from originals kept outside the repository.
// A slot whose `src` is null renders a quiet navy panel instead, so the page never shows a broken image.
// Sources and licences: public/photos/SOURCES.md.

export type PhotoSlot = {
  src: string | null;
  width: number;
  height: number;
  /** Where the subject is, for object-position when the frame crops it. */
  focus?: string;
  alt: { en: string; hi: string };
};

const empty = (alt: PhotoSlot['alt']): PhotoSlot => ({ src: null, width: 1600, height: 1067, alt });

export const photos = {
  problem: empty({ en: 'Work spread across a large site', hi: 'एक बड़ी साइट पर फैला काम' }),
  checkin: empty({ en: 'A worker checking in on a phone at the site', hi: 'साइट पर फ़ोन से चेक-इन करता कर्मचारी' }),
  security: empty({ en: 'Security staff at a gate', hi: 'गेट पर सिक्योरिटी स्टाफ़' }),
  construction: empty({ en: 'A site supervisor on a construction site', hi: 'कंस्ट्रक्शन साइट पर सुपरवाइज़र' }),
  facility: empty({ en: 'Housekeeping staff at work', hi: 'काम करता हाउसकीपिंग स्टाफ़' }),
  retail: empty({ en: 'A shop employee with a customer', hi: 'दुकान में ग्राहक के साथ कर्मचारी' }),
  hospitality: empty({ en: 'Restaurant staff at work', hi: 'काम करता रेस्टोरेंट स्टाफ़' }),
  warehouse: empty({ en: 'A warehouse worker among the shelves', hi: 'गोदाम में शेल्फ़ के बीच कर्मचारी' }),
  factory: empty({ en: 'A factory worker on the floor', hi: 'फ़ैक्ट्री में काम करता कर्मचारी' }),
  office: empty({ en: 'An owner reviewing the month at a laptop', hi: 'लैपटॉप पर महीने का हिसाब देखते मालिक' }),
} satisfies Record<string, PhotoSlot>;

export type PhotoKey = keyof typeof photos;
