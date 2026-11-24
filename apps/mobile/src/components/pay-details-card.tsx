/**
 * Read-only "Pay details" on the Account screen: the employee's own PF, UAN, ESI, PAN, Aadhaar and bank
 * account, each shown by its last 4 characters only (GET /me/pay-identity). Hidden when the server has no
 * such endpoint yet (404), refuses it or cannot be reached; changes are made by the employer.
 */
import { useEffect, useState } from 'react';
import { api } from '../lib/api/client';
import { payDetailRows, type MyPayIdentity } from '../lib/pay-identity';
import { Card, H2, Muted, Row } from './ui';

export function PayDetailsCard() {
  const [data, setData] = useState<MyPayIdentity | null>(null);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let live = true;
    api<MyPayIdentity>('/me/pay-identity').then(
      (p) => live && setData(p),
      () => live && setHidden(true),
    );
    return () => {
      live = false;
    };
  }, []);
  if (hidden || !data) return null;
  return (
    <Card>
      <H2>Pay details</H2>
      {payDetailRows(data).map((r) => (
        <Row key={r.label} label={r.label} value={r.value} />
      ))}
      <Muted>Only the last 4 characters are shown. Ask your employer to correct anything here.</Muted>
    </Card>
  );
}
