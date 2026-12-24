'use client';
import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, pget, ppost, type PlatformAdmin } from '@/lib/platform-api';
import { Button, Card, ErrorState, Field, InlineError, Input, Spinner } from '@/components/ui';
import { TwoFactorEnrol } from '@/components/platform-two-factor';
import { PlatformRangeProvider } from '@/components/platform-shell/range-context';
import { PlatformShell, usePlatformSurface } from '@/components/platform-shell/shell';

const usePlatformMe = () => useQuery({ queryKey: ['platform', 'me'], queryFn: () => pget<{ admin: PlatformAdmin }>('/auth/me'), retry: false, staleTime: 5 * 60_000 });

function ChangePassword() {
  const qc = useQueryClient();
  const [f, setF] = useState({ currentPassword: '', newPassword: '' });
  const change = useMutation({
    meta: { success: 'Password changed' },
    mutationFn: () => ppost('/auth/change-password', f),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['platform', 'me'] }),
  });
  return (
    <div className="mx-auto mt-20 max-w-md px-4">
      <Card title="Choose your own password" description="You signed in with a temporary password. Choose a new one to continue.">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); change.mutate(); }}>
          <Field label="Temporary password"><Input type="password" autoComplete="current-password" required value={f.currentPassword} onChange={(e) => setF({ ...f, currentPassword: e.target.value })} /></Field>
          <Field label="New password" hint="At least 10 characters, with letters and numbers."><Input type="password" autoComplete="new-password" required minLength={10} value={f.newPassword} onChange={(e) => setF({ ...f, newPassword: e.target.value })} /></Field>
          <InlineError error={change.error} />
          <Button type="submit" variant="primary" loading={change.isPending}>Change password</Button>
        </form>
      </Card>
    </div>
  );
}

/** The platform requires two-step sign-in and this administrator has none yet: nothing else works until it is set up. */
function RequiredTwoFactor({ admin, onSignOut }: { admin: PlatformAdmin; onSignOut: () => void }) {
  const qc = useQueryClient();
  return (
    <div className="mx-auto my-10 max-w-lg px-4 sm:mt-20">
      <Card title="Set up two-step sign-in" description="iamin365 requires every platform administrator to sign in with a code from an authenticator app as well as the password." actions={<Button size="sm" onClick={onSignOut}>Sign out</Button>}>
        <TwoFactorEnrol email={admin.email} onFinished={() => qc.invalidateQueries({ queryKey: ['platform'] })} />
      </Card>
    </div>
  );
}

export default function PlatformLayout({ children }: { children: ReactNode }) {
  usePlatformSurface();
  const me = usePlatformMe();
  if (me.error && !(me.error instanceof ApiError && me.error.status === 401)) {
    return (
      <div className="mx-auto mt-20 max-w-md">
        <ErrorState error={me.error} onRetry={() => me.refetch()} />
      </div>
    );
  }
  if (me.isLoading || !me.data) return <Spinner label="Loading platform console…" />;
  if (me.data.admin.mustChangePassword) return <ChangePassword />;

  async function signOut() {
    await ppost('/auth/logout').catch(() => undefined);
    // A full page load drops everything cached for this administrator (see the dashboard's sign-out).
    window.location.replace('/platform/login');
  }
  if (me.data.admin.twoFactor?.setupRequired) return <RequiredTwoFactor admin={me.data.admin} onSignOut={signOut} />;

  return (
    <PlatformRangeProvider>
      <PlatformShell admin={me.data.admin} onSignOut={signOut}>
        {children}
      </PlatformShell>
    </PlatformRangeProvider>
  );
}
