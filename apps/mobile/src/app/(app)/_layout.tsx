import { Stack } from 'expo-router';
import { TrackingSupervisor } from '../../components/TrackingSupervisor';
import { colors, family } from '../../lib/theme';

export default function AppLayout() {
  return (
    <>
      <TrackingSupervisor />
      <Stack
        screenOptions={{
          // Light, quiet headers that belong to the page below them: no bar colour, no shadow line.
          headerStyle: { backgroundColor: colors.bg },
          headerTintColor: colors.navy,
          headerTitleStyle: { fontFamily: family.bold, fontSize: 18, color: colors.navy },
          headerShadowVisible: false,
          headerBackButtonDisplayMode: 'minimal',
          contentStyle: { backgroundColor: colors.bg },
          animation: 'slide_from_right',
          statusBarStyle: 'dark',
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="map" options={{ title: 'Workplace map' }} />
        <Stack.Screen name="shift-details" options={{ title: 'Shift details' }} />
        <Stack.Screen name="permissions" options={{ title: 'Location permission' }} />
        <Stack.Screen name="activate" options={{ title: 'Start tracking', headerBackVisible: false, gestureEnabled: false }} />
        <Stack.Screen name="shift" options={{ title: 'My shift' }} />
        <Stack.Screen name="break" options={{ title: 'Take a break' }} />
        <Stack.Screen name="overtime" options={{ title: 'Start overtime' }} />
        <Stack.Screen name="face-enroll" options={{ title: 'Set up your face' }} />
        <Stack.Screen name="end-shift" options={{ title: 'End shift', headerShown: false }} />
        <Stack.Screen name="capture" options={{ title: 'Attendance photo', headerShown: false, gestureEnabled: false }} />
        <Stack.Screen name="success" options={{ title: 'Attendance', headerBackVisible: false, gestureEnabled: false }} />
        <Stack.Screen name="phone-check" options={{ title: 'Phone check' }} />
        <Stack.Screen name="earnings" options={{ title: 'My earnings' }} />
        <Stack.Screen name="payslip" options={{ title: 'Payslip' }} />
        <Stack.Screen name="month-statement" options={{ title: 'Monthly statement' }} />
        <Stack.Screen name="my-documents" options={{ title: 'My documents' }} />
        <Stack.Screen name="loans" options={{ title: 'Advances & loans' }} />
        <Stack.Screen name="loan-request" options={{ title: 'Request advance / loan' }} />
        <Stack.Screen name="loan" options={{ title: 'Advance / loan' }} />
        <Stack.Screen name="tasks" options={{ title: 'My tasks' }} />
        <Stack.Screen name="task" options={{ title: 'Task' }} />
        <Stack.Screen name="sos" options={{ title: 'SOS', headerStyle: { backgroundColor: colors.danger }, headerTintColor: colors.white, headerTitleStyle: { fontFamily: family.bold, fontSize: 18, color: colors.white }, statusBarStyle: 'light' }} />
        <Stack.Screen name="messages" options={{ title: 'Announcements' }} />
        <Stack.Screen name="security" options={{ title: 'Sign-in & security' }} />
        <Stack.Screen name="delete-account" options={{ title: 'Delete my account' }} />
        <Stack.Screen name="completed" options={{ title: 'Shift completed', headerBackVisible: false, gestureEnabled: false }} />
      </Stack>
    </>
  );
}
