/**
 * Request account deletion (the in-app path Apple and Google ask for). Nothing is deleted by the app: the request goes
 * to the company owner, and records the law requires are kept. See API-CONTRACT-AUTH.md "Account deletion requests".
 */
import { useCallback, useEffect, useState } from 'react';

import { api, errorMessage } from '../../lib/api/client';
import { Badge, Banner, Body, Button, Card, ErrorState, Field, Gap, H2, Loading, Muted, Screen } from '../../components/ui';
import { space } from '../../lib/theme';
import { Dialog } from '../../lib/dialog';

interface DeletionRequest {
  id: string;
  status: 'REQUESTED' | 'ACKNOWLEDGED' | 'COMPLETED' | 'REJECTED' | 'CANCELLED';
  reason: string | null;
  requestedAt: string;
  resolvedAt: string | null;
  resolutionNote: string | null;
}

const STATUS: Record<DeletionRequest['status'], { label: string; tone: 'warning' | 'info' | 'success' | 'danger' | 'neutral' }> = {
  REQUESTED: { label: 'Requested', tone: 'warning' },
  ACKNOWLEDGED: { label: 'Being handled', tone: 'info' },
  COMPLETED: { label: 'Completed', tone: 'success' },
  REJECTED: { label: 'Declined', tone: 'danger' },
  CANCELLED: { label: 'Cancelled', tone: 'neutral' },
};

export default function DeleteAccountScreen() {
  const [request, setRequest] = useState<DeletionRequest | null | undefined>(undefined);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setRequest(await api<DeletionRequest | null>('/auth/account/deletion-request'));
    } catch (e) {
      setLoadError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const send = async () => {
    if (!password) return setError('Enter your current password.');
    setBusy(true);
    setError(null);
    try {
      setRequest(await api<DeletionRequest>('/auth/account/deletion-request', { method: 'POST', body: { currentPassword: password, reason: reason.trim() || undefined } }));
      setPassword('');
      setReason('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const cancel = () =>
    Dialog.alert('Cancel your request?', 'Your account stays as it is.', [
      { text: 'Keep request', style: 'cancel' },
      {
        text: 'Cancel request',
        onPress: async () => {
          try {
            await api('/auth/account/deletion-request/cancel', { method: 'POST', body: {} });
            await load();
          } catch (e) {
            Dialog.alert('Not cancelled', errorMessage(e));
          }
        },
      },
    ]);

  if (loadError && request === undefined) return <Screen><ErrorState message={loadError} onRetry={() => void load()} /></Screen>;
  if (request === undefined) return <Loading />;
  const open = request && (request.status === 'REQUESTED' || request.status === 'ACKNOWLEDGED');

  return (
    <Screen>
      <Card>
        <H2>What happens</H2>
        <Body>Your request goes to your company’s owner. They close your sign-in and remove or anonymise the personal details that no longer need to be kept. Nothing is deleted straight away, and you stay signed in until then.</Body>
        <Gap size={space.sm} />
        <H2>What is kept</H2>
        <Body>• Attendance, hours, leave and payroll records, payslips and tax details, for as long as labour and tax law require.</Body>
        <Body>• The record of changes made with your account (audit log).</Body>
      </Card>

      {request ? (
        <Card>
          <H2>Your request</H2>
          <Badge label={STATUS[request.status].label} tone={STATUS[request.status].tone} />
          <Muted>{`Sent ${new Date(request.requestedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`}</Muted>
          {request.resolutionNote ? <Body>{request.resolutionNote}</Body> : null}
          {open ? <Button title="Cancel my request" variant="secondary" onPress={cancel} /> : null}
        </Card>
      ) : null}

      {!open ? (
        <Card>
          <H2>Request account deletion</H2>
          <Field label="Reason (optional)" value={reason} onChangeText={setReason} multiline maxLength={1000} />
          <Field label="Current password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="current-password" textContentType="password" error={error} />
          <Button title="Send deletion request" variant="danger" onPress={send} loading={busy} />
          <Muted center>Your administrator is told by e-mail.</Muted>
        </Card>
      ) : (
        <Banner tone="info" title="Your request is with your company" message="You will be told when it has been handled." />
      )}
    </Screen>
  );
}
