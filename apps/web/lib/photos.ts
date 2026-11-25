// Every photograph on the site, in one place. Files live in public/photos as WebP, prepared by
// scripts/prepare-photos.mjs (crop, resize, compress) from originals kept outside the repository.
// A slot whose `src` is null renders a quiet navy panel instead, so the page never shows a broken image.
// Sources and licences: public/photos/SOURCES.md (Pexels License: free for commercial use, no attribution required).

export type PhotoKey = 'problem' | 'checkin' | 'security' | 'construction' | 'facility' | 'retail' | 'hospitality' | 'warehouse' | 'factory' | 'office';

export type PhotoSlot = {
  src: string | null;
  width: number;
  height: number;
  /** Where the subject is, for object-position when the frame crops it. */
  focus?: string;
  alt: { en: string; hi: string };
};

export const photos: Record<PhotoKey, PhotoSlot> = {
  problem: { src: '/photos/problem.webp', width: 2560, height: 1440, focus: '60% 50%', alt: { en: 'A large construction site seen from above, with crews working across it', hi: 'ऊपर से दिखती एक बड़ी कंस्ट्रक्शन साइट, जहाँ कई जगह टीमें काम कर रही हैं' } },
  checkin: { src: '/photos/checkin.webp', width: 1800, height: 1440, focus: '40% 40%', alt: { en: 'A site engineer in a hard hat checking a device at a construction site', hi: 'कंस्ट्रक्शन साइट पर हेलमेट पहने एक इंजीनियर डिवाइस देखती हुई' } },
  security: { src: '/photos/security.webp', width: 1280, height: 1600, focus: '50% 30%', alt: { en: 'A security guard in uniform on duty', hi: 'ड्यूटी पर वर्दी में एक सिक्योरिटी गार्ड' } },
  construction: { src: '/photos/construction.webp', width: 2000, height: 1250, focus: '55% 45%', alt: { en: 'Two construction workers in helmets on a site with a crane', hi: 'क्रेन वाली साइट पर हेलमेट पहने दो कंस्ट्रक्शन कर्मचारी' } },
  facility: { src: '/photos/facility.webp', width: 1400, height: 1050, alt: { en: 'Housekeeping staff making a bed in a hotel room', hi: 'होटल के कमरे में बिस्तर लगाता हाउसकीपिंग स्टाफ़' } },
  retail: { src: '/photos/retail.webp', width: 1400, height: 1050, alt: { en: 'A shopkeeper at work in a busy grocery store', hi: 'भरी हुई किराना दुकान में काम करते दुकानदार' } },
  hospitality: { src: '/photos/hospitality.webp', width: 1400, height: 1050, focus: '55% 40%', alt: { en: 'A waiter carrying an order in a restaurant', hi: 'रेस्टोरेंट में ऑर्डर ले जाता वेटर' } },
  warehouse: { src: '/photos/warehouse.webp', width: 1400, height: 1050, alt: { en: 'A warehouse aisle with shelving and a forklift', hi: 'शेल्फ़ और फ़ोर्कलिफ़्ट वाला गोदाम का गलियारा' } },
  factory: { src: '/photos/factory.webp', width: 1400, height: 1050, alt: { en: 'A textile factory worker folding fabric on the floor', hi: 'टेक्सटाइल फ़ैक्ट्री में कपड़ा तह करती कर्मचारी' } },
  office: { src: '/photos/office.webp', width: 1800, height: 1350, alt: { en: 'A business owner at a laptop with a phone in hand', hi: 'हाथ में फ़ोन लिए लैपटॉप पर काम करते व्यवसायी' } },
};
