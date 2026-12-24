/**
 * Whether this phone has seen the welcome screens. Stored locally; people who were already signed in before the
 * welcome existed are marked as onboarded, so nobody is sent through it twice.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'ts.onboarded.v1';
type Ctx = { onboarded: boolean | null; finish: () => void };
const OnboardingCtx = createContext<Ctx>({ onboarded: true, finish: () => undefined });

export function OnboardingProvider({ children }: { children: ReactNode }) {
  const [onboarded, setOnboarded] = useState<boolean | null>(null);
  useEffect(() => {
    AsyncStorage.getItem(KEY).then(
      (v) => setOnboarded(v === '1'),
      () => setOnboarded(true), // storage unavailable: never block sign-in behind the welcome
    );
  }, []);
  const finish = useCallback(() => {
    setOnboarded(true);
    void AsyncStorage.setItem(KEY, '1').catch(() => undefined);
  }, []);
  return <OnboardingCtx.Provider value={{ onboarded, finish }}>{children}</OnboardingCtx.Provider>;
}

export const useOnboarding = () => useContext(OnboardingCtx);
