'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { rememberSignInContext } from '../extension-bridge';

function Feature({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="signin-feature">
      <span className="signin-icon" aria-hidden="true">
        {icon}
      </span>
      <strong>{title}</strong>
      <p>{children}</p>
    </li>
  );
}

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
    <div className="signin-page">
      <div className="signin-brand">
        <span className="signin-mark" aria-hidden="true">
          D
        </span>
        <span>Job Diligence</span>
      </div>

      <p className="signin-eyebrow">Sign in</p>
      <h1>Know the company before you apply.</h1>
      <p className="signin-lede">
        Ratings, layoff signals, and recent news for the company behind the job — right inside LinkedIn.
      </p>

      <div className="signin-preview" aria-hidden="true">
        <div className="signin-preview-top">
          <span>Job Diligence</span>
          <span className="signin-preview-live">Live</span>
        </div>
        <div className="signin-preview-company">
          <div>
            <span className="signin-preview-name">Stripe</span>
            <span className="signin-preview-role">Software Engineer</span>
          </div>
          <span className="signin-preview-score">4.2</span>
        </div>
        <div className="signin-preview-ratings">
          <div>
            <span>Glassdoor</span>
            <strong>4.2</strong>
          </div>
          <div>
            <span>AmbitionBox</span>
            <strong>4.0</strong>
          </div>
        </div>
        <div className="signin-preview-status">
          <span className="signin-preview-dot" />
          No recent layoffs
        </div>
      </div>

      <button className="primary signin-google" type="button" onClick={continueWithGoogle} disabled={busy}>
        {busy ? 'Opening Google…' : 'Continue with Google'}
      </button>
      <p className="status" role="status">
        {status}
      </p>

      <ul className="signin-features">
        <Feature
          title="Ratings at a glance"
          icon={
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round">
              <path d="M8 2.2l1.8 3.6 4 .6-2.9 2.8.7 3.9L8 11.3l-3.6 1.8.7-3.9L2.2 6.4l4-.6L8 2.2Z" />
            </svg>
          }
        >
          Glassdoor and AmbitionBox scores on the job.
        </Feature>
        <Feature
          title="Layoff signals"
          icon={
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M8 2.2 13 4v3.2c0 2.7-1.9 4.9-5 6.1-3.1-1.2-5-3.4-5-6.1V4l5-1.8Z" />
              <path d="M8 6v2.3M8 10.8v.1" />
            </svg>
          }
        >
          Recent layoffs and news, surfaced before you apply.
        </Feature>
        <Feature
          title="Job-list badges"
          icon={
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M5.5 4h8M5.5 8h8M5.5 12h5" />
              <path d="M2.8 4h.1M2.8 8h.1M2.8 12h.1" />
            </svg>
          }
        >
          Scores right on the LinkedIn job list.
        </Feature>
        <Feature
          title="Recently viewed"
          icon={
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="8" cy="8" r="5.6" />
              <path d="M8 5v3.2l2.1 1.2" />
            </svg>
          }
        >
          Jump back to companies you checked today.
        </Feature>
      </ul>
    </div>
  );
}
