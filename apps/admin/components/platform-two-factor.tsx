'use client';
/**
 * Two-step sign-in for platform administrators: setting up an authenticator app (password, QR code, first code)
 * and the recovery codes shown once afterwards. Used by the Account page and by the forced set-up screen when the
 * platform requires two-step sign-in.
 */
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check, Copy, Download } from 'lucide-react';
import { ppost, type TwoFactorSetup } from '@/lib/platform-api';
import { recoveryCodesText, secondFactorInput, svgDataUri } from '@/lib/platform-status';
import { Button, Callout, Field, InlineError, Input } from './ui';

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      setTimeout(() => setCopied(null), 2000);
    } catch {
      /* clipboard blocked: the text stays selectable */
    }
  };
  return { copied, copy };
}

/** Six-digit code box: numeric keyboard on phones, filled in by password managers and iOS/Android. */
export function CodeInput({ value, onChange, id, autoFocus }: { value: string; onChange: (v: string) => void; id?: string; autoFocus?: boolean }) {
  return (
    <Input
      id={id}
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern="\d{3}\s?\d{3}"
      maxLength={7}
      required
      autoFocus={autoFocus}
      placeholder="123 456"
      className="tabular max-w-40 tracking-widest"
      value={value}
      onChange={(e) => onChange(e.target.value.replace(/[^\d ]/g, ''))}
    />
  );
}

/** The recovery codes, shown once, with copy and download. `onDone` is offered only after they were saved. */
export function RecoveryCodes({ email, codes, onDone }: { email: string; codes: string[]; onDone?: () => void }) {
  const { copied, copy } = useCopy();
  const [saved, setSaved] = useState(false);
  const text = recoveryCodesText(email, codes);
  const download = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: 'geoattend-platform-recovery-codes.txt' });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setSaved(true);
  };
  return (
    <div className="space-y-3">
      <Callout tone="warning">Save these recovery codes now: they are shown only once. Each one signs you in once if you lose your phone.</Callout>
      <ol aria-label="Recovery codes" className="grid grid-cols-1 gap-1.5 rounded-md bg-gray-100 p-3 font-mono text-sm min-[360px]:grid-cols-2">
        {codes.map((c) => <li key={c} className="select-all">{c}</li>)}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => { copy('codes', codes.join('\n')); setSaved(true); }}>
          {copied === 'codes' ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
          {copied === 'codes' ? 'Copied' : 'Copy codes'}
        </Button>
        <Button type="button" onClick={download}><Download className="h-4 w-4" aria-hidden /> Download .txt</Button>
        {onDone && (
          <Button type="button" variant="primary" className="ml-auto" onClick={onDone} disabled={!saved} title={saved ? undefined : 'Copy or download the codes first'}>
            I have saved them
          </Button>
        )}
      </div>
      {onDone && !saved && <p className="text-xs text-gray-500">Copy or download the codes to continue.</p>}
    </div>
  );
}

/**
 * Sets up (or replaces) the authenticator: 1) password (and, when replacing one, a code from it or a recovery code),
 * 2) scan the QR code or type the secret, 3) the first code.
 * Then the recovery codes are shown once. Turning it on ends the administrator's other sign-ins (this one stays).
 */
export function TwoFactorEnrol({ email, replacing, onFinished, onCancel }: { email: string; replacing?: boolean; onFinished: () => void; onCancel?: () => void }) {
  const [password, setPassword] = useState('');
  const [current, setCurrent] = useState('');
  const [currentMode, setCurrentMode] = useState<'code' | 'recovery'>('code');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const { copied, copy } = useCopy();
  const start = useMutation({
    mutationFn: () => {
      // Replacing an authenticator that is on: the API also needs a code from it, or an unused recovery code.
      if (!replacing) return ppost<TwoFactorSetup>('/auth/two-factor/setup', { password });
      const f = secondFactorInput(current, currentMode);
      if (!f) return Promise.reject(new Error(currentMode === 'code' ? 'Enter the 6-digit code from your current authenticator app.' : 'Enter one of your recovery codes.'));
      return ppost<TwoFactorSetup>('/auth/two-factor/setup', { password, ...f });
    },
    onSuccess: (s) => {
      setSetup(s);
      setPassword('');
      setCurrent('');
    },
  });
  const enable = useMutation({
    mutationFn: () => {
      const c = secondFactorInput(code, 'code');
      if (!c || !('code' in c)) return Promise.reject(new Error('Enter the 6-digit code from your authenticator app.'));
      return ppost<{ recoveryCodes: string[] }>('/auth/two-factor/enable', c);
    },
    onSuccess: (r) => setCodes(r.recoveryCodes),
  });

  if (codes) {
    return (
      <div className="space-y-3">
        <Callout tone="success">Two-step sign-in is on. Your other sign-ins were ended; this one stays.</Callout>
        <RecoveryCodes email={email} codes={codes} onDone={onFinished} />
      </div>
    );
  }

  if (!setup) {
    return (
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); start.mutate(); }}>
        <p className="text-sm text-gray-600">
          {replacing ? 'Moving to a new phone? Set the authenticator up again: the old one stops working once the new one is confirmed.' : 'Use an authenticator app such as Google Authenticator, Microsoft Authenticator or 1Password. You will need a code from it each time you sign in.'}
        </p>
        <Field label="Your password"><Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
        {replacing && (
          <>
            {currentMode === 'code' ? (
              <Field label="Code from your current authenticator app"><CodeInput value={current} onChange={setCurrent} /></Field>
            ) : (
              <Field label="Recovery code"><Input autoComplete="off" spellCheck={false} required placeholder="K7QF2-MX9DA" className="max-w-48 font-mono" value={current} onChange={(e) => setCurrent(e.target.value)} /></Field>
            )}
            <button
              type="button"
              className="text-xs text-primary-700 underline"
              onClick={() => {
                setCurrentMode(currentMode === 'code' ? 'recovery' : 'code');
                setCurrent('');
                start.reset();
              }}
            >
              {currentMode === 'code' ? 'Lost the old phone? Use a recovery code instead' : 'Use a code from the authenticator app instead'}
            </button>
          </>
        )}
        <InlineError error={start.error} />
        <div className="flex flex-wrap justify-end gap-2">
          {onCancel && <Button type="button" onClick={onCancel}>Cancel</Button>}
          <Button type="submit" variant="primary" loading={start.isPending}>Continue</Button>
        </div>
      </form>
    );
  }

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); enable.mutate(); }}>
      <ol className="list-decimal space-y-4 pl-5 text-sm text-gray-700">
        <li>
          <p>Scan this QR code with your authenticator app.</p>
          {/* The API's own SVG, shown as an image (never inserted as markup). */}
          <img src={svgDataUri(setup.qrSvg)} alt="QR code for the authenticator app. If you cannot scan it, type the setup key below." className="mt-2 h-48 w-48 rounded-md border border-gray-200 bg-white p-1" />
        </li>
        <li>
          <p>Cannot scan? Add an account in the app and type this setup key (time-based):</p>
          <div className="mt-2 flex items-stretch gap-2">
            <code className="min-w-0 flex-1 select-all break-all rounded-md bg-gray-100 p-2.5 font-mono text-sm">{setup.secret}</code>
            <Button type="button" onClick={() => copy('secret', setup.secret.replace(/\s+/g, ''))} aria-label="Copy setup key">
              {copied === 'secret' ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
              {copied === 'secret' ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <a href={setup.otpauthUrl} className="mt-1 inline-block text-xs text-primary-700 underline sm:hidden">Open in an authenticator app on this phone</a>
        </li>
        <li>
          <label htmlFor="tf-first-code">Enter the 6-digit code the app now shows.</label>
          <div className="mt-2"><CodeInput id="tf-first-code" value={code} onChange={setCode} autoFocus /></div>
        </li>
      </ol>
      <InlineError error={enable.error} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" onClick={() => { setSetup(null); setCode(''); enable.reset(); onCancel?.(); }}>Cancel</Button>
        <Button type="submit" variant="primary" loading={enable.isPending}>Turn on two-step sign-in</Button>
      </div>
    </form>
  );
}
