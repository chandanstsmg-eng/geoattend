// The background location task must be defined at module load, before anything else runs.
import '../lib/tracking/task';

import { useEffect } from 'react';
import { View } from 'react-native';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AuthProvider, useAuth } from '../lib/auth';
import { configureNotificationHandler, ensureNotificationChannel } from '../lib/notifications';
import { OnboardingProvider, useOnboarding } from '../lib/onboarding';
import { queryClient } from '../lib/queryClient';
import { colors } from '../lib/theme';
import { BrandIntro } from '../components/brand-intro';
import { DialogHost } from '../lib/dialog';

SplashScreen.preventAutoHideAsync().catch(() => undefined);
SplashScreen.setOptions({ duration: 250, fade: true });
configureNotificationHandler();
void ensureNotificationChannel();

function RootNavigator() {
  const { status } = useAuth();
  const { onboarded, finish } = useOnboarding();
  const ready = status !== 'loading' && onboarded !== null;
  useEffect(() => {
    if (ready) SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);
  // People who were signed in before the welcome existed never see it.
  useEffect(() => {
    if (status === 'signedIn' && onboarded === false) finish();
  }, [status, onboarded, finish]);

  return (
    <View style={{ flex: 1, backgroundColor: colors.navy }}>
      {ready ? (
        <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg }, animation: 'fade' }}>
          <Stack.Protected guard={status === 'signedIn'}>
            <Stack.Screen name="(app)" />
          </Stack.Protected>
          <Stack.Protected guard={status !== 'signedIn' && !onboarded}>
            <Stack.Screen name="welcome" />
          </Stack.Protected>
          <Stack.Protected guard={status !== 'signedIn' && !!onboarded}>
            <Stack.Screen name="login" />
            <Stack.Screen name="forgot-password" options={{ animation: 'slide_from_right' }} />
          </Stack.Protected>
        </Stack>
      ) : null}
      {/* The brand moment sits above the first screen and lifts away; the splash screen covers loading. */}
      <BrandIntro ready={ready} />
      <DialogHost />
    </View>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <OnboardingProvider>
            <StatusBar style="light" />
            <RootNavigator />
          </OnboardingProvider>
        </AuthProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
