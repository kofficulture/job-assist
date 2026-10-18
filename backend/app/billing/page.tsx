'use client';

import { useEffect, useState } from 'react';
import { messageExtension, rememberSignInContext } from '../extension-bridge';

const COUNTRIES = [
  ['IN', 'India'],
  ['US', 'United States'],
  ['GB', 'United Kingdom'],
  ['CA', 'Canada'],
  ['AU', 'Australia'],
  ['SG', 'Singapore'],
  ['AE', 'United Arab Emirates'],
  ['DE', 'Germany']
] as const;

function defaultCountry(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  if (zone === 'Asia/Kolkata' || zone === 'Asia/Calcutta') return 'IN';
  return 'US';
}

interface CheckoutResponse {
  provider?: 'paddle' | 'razorpay';
  url?: string;
  keyId?: string;
  subscriptionId?: string;
  orderId?: string;
  amount?: number;
  currency?: string;
  description?: string;
  error?: string;
  code?: string;
}

interface RazorpayCheckout {
  open: () => void;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => RazorpayCheckout;
  }
}

function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve();
    script.onerror = () => reject(new Error('Razorpay checkout failed to load'));
    document.body.appendChild(script);
  });
}

export default function BillingPage() {
  const [country, setCountry] = useState('US');
  const [status, setStatus] = useState('');
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const india = country === 'IN';

  useEffect(() => {
    rememberSignInContext();
    setCountry(defaultCountry());
  }, []);

  async function accessToken(): Promise<string | null> {
    const response = (await messageExtension({ type: 'JD_GET_SESSION' })) as { accessToken?: string } | null;
    return response?.accessToken || null;
  }

  async function pollPro(token: string) {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      const account = await fetch('/api/account', { headers: { Authorization: `Bearer ${token}` } });
      if (!account.ok) continue;
      const body = (await account.json()) as { plan?: string };
      if (body.plan === 'pro') {
        await messageExtension({ type: 'JD_REFRESH' });
        setError(false);
        setStatus('Pro is active. Reload the LinkedIn tab to see the job-list badges.');
        return;
      }
    }
    setError(false);
    setStatus('Payment submitted. Pro unlocks when the payment notification arrives. Reload the extension options page in a minute.');
  }

  async function buy(product: 'monthly' | 'pass') {
    setBusy(true);
    setError(false);
    setStatus('Starting checkout…');
    try {
      const token = await accessToken();
      if (!token) {
        setError(true);
        setStatus('Sign in from the extension first, then open upgrade again.');
        setBusy(false);
        return;
      }

      const response = await fetch('/api/billing/checkout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ country, product })
      });
      const body = (await response.json()) as CheckoutResponse;
      if (!response.ok) {
        setError(true);
        setStatus(body.error || 'Could not start checkout.');
        setBusy(false);
        return;
      }

      if (body.provider === 'paddle' && body.url) {
        window.location.href = body.url;
        return;
      }

      if (body.provider === 'razorpay' && body.keyId && (body.subscriptionId || body.orderId)) {
        await loadRazorpay();
        if (!window.Razorpay) throw new Error('Razorpay checkout failed to load');
        const options: Record<string, unknown> = {
          key: body.keyId,
          name: 'Job Diligence',
          description: body.description,
          handler() {
            setStatus('Payment received. Waiting for confirmation…');
            void pollPro(token);
          }
        };
        if (body.subscriptionId) options.subscription_id = body.subscriptionId;
        if (body.orderId) {
          options.order_id = body.orderId;
          options.amount = body.amount;
          options.currency = body.currency;
        }
        const checkout = new window.Razorpay(options);
        checkout.open();
        setStatus('');
        setBusy(false);
        return;
      }

      setError(true);
      setStatus('Checkout did not return a payment page.');
    } catch {
      setError(true);
      setStatus('Could not start checkout.');
    }
    setBusy(false);
  }

  return (
    <>
      <h1>Upgrade</h1>
      <p>
        {india
          ? 'India pays in rupees with Razorpay. The monthly price is the one on your Razorpay plan, and the 90-day pass uses the amount configured on the server.'
          : 'This country pays with Paddle. Monthly is $6.99. The 90-day pass is $14.99. Tax is added by Paddle.'}
      </p>
      <label htmlFor="country">Billing country</label>
      <select id="country" value={country} onChange={(event) => setCountry(event.target.value)}>
        {COUNTRIES.map(([code, name]) => (
          <option key={code} value={code}>
            {name}
          </option>
        ))}
      </select>
      <div className="actions">
        <button type="button" disabled={busy} onClick={() => buy('monthly')}>
          {india ? 'Monthly subscription' : 'Monthly · $6.99'}
        </button>
        <button type="button" disabled={busy} onClick={() => buy('pass')}>
          {india ? '90-day pass' : '90-day pass · $14.99'}
        </button>
      </div>
      <p className={error ? 'status error' : 'status'}>{status}</p>
    </>
  );
}
