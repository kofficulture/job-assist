'use client';

import { useEffect, useState } from 'react';
import { rememberSignInContext } from '../extension-bridge';

export default function LoginPage() {
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    rememberSignInContext();
  }, []);

  async function continueWithGoogle() {
    setBusy(true);
    setStatus('');
    rememberSignInContext();
    try {
      const redirect = new URL('/auth/callback', window.location.origin);
      const response = await fetch('/api/auth/start?redirect=' + encodeURIComponent(redirect.toString()));
      const body = (await response.json()) as { url?: string; error?: string };
      if (!response.ok || !body.url) {
        setStatus(body.error || 'Google sign-in is unavailable.');
        setBusy(false);
        return;
      }
      window.location.href = body.url;
    } catch {
      setStatus('Could not reach the server.');
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Sign in</h1>
      <p>Google sign-in attaches your 5 free companies a day to this account. A paid plan removes that cap and unlocks the job-list badges.</p>
      <button className="primary" type="button" onClick={continueWithGoogle} disabled={busy}>
        Continue with Google
      </button>
      <p className={status ? 'status error' : 'status'}>{status}</p>
    </>
  );
}
