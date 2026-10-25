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

interface Prices {
  currency: string;
  monthly: number | null;
  pass: number | null;
}

function money(minor: number | null, currency: string): string | null {
  if (minor === null || !Number.isFinite(minor)) return null;
  const whole = minor % 100 === 0;
  return new Intl.NumberFormat(currency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: whole ? 0 : 2
  }).format(minor / 100);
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
  const [chosen, setChosen] = useState<'monthly' | 'pass' | null>(null);
  const [prices, setPrices] = useState<Prices>({ currency: 'USD', monthly: 699, pass: 1499 });
  const [status, setStatus] = useState('');
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const india = country === 'IN';

  useEffect(() => {
    rememberSignInContext();
    const params = new URLSearchParams(window.location.search);
    const requestedCountry = params.get('country');
    setCountry(
      requestedCountry && COUNTRIES.some(([code]) => code === requestedCountry) ? requestedCountry : defaultCountry()
    );
    const requested = params.get('product');
    if (requested === 'monthly' || requested === 'pass') setChosen(requested);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/billing/prices?country=${encodeURIComponent(country)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((body: Prices | null) => {
        if (cancelled || !body) return;
        setPrices(body);
      })
      .catch(() => {
        // Keep the fallback prices.
      });
    return () => {
      cancelled = true;
    };
  }, [country]);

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

  const expectedCurrency = india ? 'INR' : 'USD';
  const monthlyPrice = prices.currency === expectedCurrency ? money(prices.monthly, expectedCurrency) : null;
  const passPrice = prices.currency === expectedCurrency ? money(prices.pass, expectedCurrency) : null;

  return (
    <>
      <h1>Upgrade</h1>
      {chosen && (
        <p className="chosen-plan">
          Selected: <strong>{chosen === 'monthly' ? 'Monthly' : '90-day pass'}</strong>. Choose your billing country, then continue.
        </p>
      )}
      <p>
        {india
          ? monthlyPrice && passPrice
            ? `India pays in rupees with Razorpay. Monthly is ${monthlyPrice} and the 90-day pass is ${passPrice}. Tax may apply.`
            : 'India pays in rupees with Razorpay. The amount is confirmed before payment.'
          : `This country pays with Paddle. Monthly is ${monthlyPrice ?? '$6.99'}. The 90-day pass is ${passPrice ?? '$14.99'}. Tax is added by Paddle.`}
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
        <button
          type="button"
          className={chosen === 'monthly' ? 'chosen' : undefined}
          disabled={busy}
          onClick={() => buy('monthly')}
        >
          {monthlyPrice ? `Monthly · ${monthlyPrice}` : 'Monthly subscription'}
        </button>
        <button
          type="button"
          className={chosen === 'pass' ? 'chosen' : undefined}
          disabled={busy}
          onClick={() => buy('pass')}
        >
          {passPrice ? `90-day pass · ${passPrice}` : '90-day pass'}
        </button>
      </div>
      <p className={error ? 'status error' : 'status'}>{status}</p>
    </>
  );
}
