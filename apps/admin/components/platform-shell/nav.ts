import { Boxes, CircleUser, CreditCard, LayoutDashboard, Layers, Mail, ScrollText, Settings, Building, type LucideIcon } from 'lucide-react';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Shown in the command palette under the label. */
  hint: string;
  /** Extra words the command palette matches. */
  keywords?: string;
  group: 'main' | 'configure' | 'you';
}

/** Every console section, in sidebar order. Routes are unchanged from the previous top navigation. */
export const NAV: NavItem[] = [
  { href: '/platform', label: 'Overview', icon: LayoutDashboard, hint: 'Revenue, subscriptions, growth and health', keywords: 'dashboard home', group: 'main' },
  { href: '/platform/companies', label: 'Companies', icon: Building, hint: 'Every customer company', keywords: 'customers tenants organisations organizations', group: 'main' },
  { href: '/platform/billing', label: 'Billing', icon: CreditCard, hint: 'Invoices, payments and subscriptions', keywords: 'invoices payments subscriptions renewals money', group: 'main' },
  { href: '/platform/plans', label: 'Plans', icon: Layers, hint: 'Prices and billing plans', keywords: 'pricing price', group: 'configure' },
  { href: '/platform/editions', label: 'Editions', icon: Boxes, hint: 'Feature sets and limits', keywords: 'features limits tiers', group: 'configure' },
  { href: '/platform/emails', label: 'E-mails', icon: Mail, hint: 'Templates and delivery', keywords: 'email mail templates outbox', group: 'configure' },
  { href: '/platform/settings', label: 'Settings', icon: Settings, hint: 'Sign-up, grace period, support, security', keywords: 'configuration preferences', group: 'configure' },
  { href: '/platform/audit', label: 'Audit log', icon: ScrollText, hint: 'Who changed what', keywords: 'history log changes', group: 'configure' },
  { href: '/platform/account', label: 'Account', icon: CircleUser, hint: 'Your password and two-step sign-in', keywords: 'profile password 2fa two-factor', group: 'you' },
];

export const NAV_GROUP_LABEL: Record<NavItem['group'], string> = { main: 'Operate', configure: 'Configure', you: 'You' };

export const isActive = (href: string, path: string) => (href === '/platform' ? path === '/platform' : path === href || path.startsWith(`${href}/`));
