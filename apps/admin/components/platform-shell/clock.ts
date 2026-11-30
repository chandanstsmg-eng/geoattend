'use client';
import { useEffect, useState } from 'react';

/** A clock that ticks every 30 s (greeting, "updated 3 min ago"); null on the server so nothing mismatches. */
export function useMinuteClock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}
