'use client';

import { useEffect, useState } from 'react';
import { messageExtension, rememberExtensionId } from '../../extension-bridge';

export default function AuthCallbackPage() {
  const [status, setStatus] = useState('Signing you in…');

  useEffect(() => {
    rememberExtensionId();
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const query = new URLSearchParams(window.location.search);
    const error = hash.get('error_description') || query.get('error_description');
    const accessToken = hash.get('access_token');
    const refreshToken = hash.get('refresh_token');
    const expiresIn = Number(hash.get('expires_in') || 3600);

    if (error || !accessToken || !refreshToken) {
      setStatus(error || 'Sign-in did not finish. Close this tab and try again from the extension.');
      return;
    }

    messageExtension({
      type: 'JD_AUTH',
      accessToken,
      refreshToken,
      expiresAt: Date.now() + (Number.isFinite(expiresIn) ? expiresIn : 3600) * 1000
    }).then((response: unknown) => {
      const ok = !!response && (response as { ok?: boolean }).ok === true;
      setStatus(
        ok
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
