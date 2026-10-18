'use client';

import { useEffect, useState } from 'react';
import { messageExtension, rememberSignInContext } from '../../extension-bridge';

export default function AuthCallbackPage() {
  const [status, setStatus] = useState('Signing you in…');

  useEffect(() => {
    const { handoff } = rememberSignInContext();
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const query = new URLSearchParams(window.location.search);
    const error = hash.get('error_description') || query.get('error_description');
    const accessToken = hash.get('access_token');
    const refreshToken = hash.get('refresh_token');
    const expiresIn = Number(hash.get('expires_in') || 3600);
    window.history.replaceState(null, '', window.location.pathname + window.location.search);

    if (error || !accessToken || !refreshToken) {
      setStatus(error || 'Sign-in did not finish. Close this tab and try again from the extension.');
      return;
    }

    const session = {
      type: 'JD_AUTH',
      accessToken,
      refreshToken,
      expiresAt: Date.now() + (Number.isFinite(expiresIn) ? expiresIn : 3600) * 1000
    };

    // The page message reaches the extension only on localhost. The handoff
    // code is the path that still works when that message does not.
    Promise.all([
      messageExtension(session),
      handoff
        ? fetch('/api/auth/handoff', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              code: handoff,
              accessToken: session.accessToken,
              refreshToken: session.refreshToken,
              expiresAt: session.expiresAt
            })
          })
        : Promise.resolve(null)
    ]).then(([response, posted]) => {
      const messaged = !!response && (response as { ok?: boolean }).ok === true;
      const stored = !!posted && posted.ok;
      setStatus(
        messaged || stored
          ? 'You are signed in. You can close this tab and return to LinkedIn.'
          : 'Signed in with Google, but the extension did not receive it. Open Sign in from the extension and try again.'
      );
    });
  }, []);

  return (
    <>
      <h1>Job Diligence</h1>
      <p>{status}</p>
    </>
  );
}
