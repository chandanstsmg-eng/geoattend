import { Tabs } from 'expo-router';
import { CalendarDays, Home, Palmtree, ShieldCheck, UserRound } from 'lucide-react-native';
import { PageHeader, TabBar } from '../../../components/chrome';
import { colors } from '../../../lib/theme';

const icons = { index: Home, history: CalendarDays, leave: Palmtree, privacy: ShieldCheck, account: UserRound };
const subtitles: Record<string, string> = {
  history: 'Your check-ins, hours and status',
  leave: 'Requests, balances and holidays',
  privacy: 'What is collected, and when',
  account: 'Profile, security and help',
};

export default function TabsLayout() {
  return (
    <Tabs
      tabBar={(props) => <TabBar {...props} icons={icons} />}
      screenOptions={({ route }) => ({
        header: ({ options }) => <PageHeader title={(options.headerTitle as string) ?? (options.title as string)} subtitle={subtitles[route.name]} />,
        sceneStyle: { backgroundColor: colors.bg },
        animation: 'shift',
      })}
    >
      <Tabs.Screen name="index" options={{ title: 'Home', headerShown: false }} />
      <Tabs.Screen name="history" options={{ title: 'History', headerTitle: 'History' }} />
      <Tabs.Screen name="leave" options={{ title: 'Leave', headerTitle: 'Leave' }} />
      <Tabs.Screen name="privacy" options={{ title: 'Privacy', headerTitle: 'Privacy' }} />
      <Tabs.Screen name="account" options={{ title: 'Account', headerTitle: 'Account' }} />
    </Tabs>
  );
}
