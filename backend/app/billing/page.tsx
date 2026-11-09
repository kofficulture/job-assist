'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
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

interface RazorpayPaymentResponse {
  razorpay_payment_id?: string;
  razorpay_order_id?: string;
  razorpay_subscription_id?: string;
  razorpay_signature?: string;
}

interface Prices {
  currency: string;
  monthly: number | null;
  pass: number | null;
}

interface AccountInfo {
  plan?: string;
  product?: string | null;
  periodEnd?: number | null;
  cancelAtPeriodEnd?: boolean;
}

interface PlanInfo {
  product: 'monthly' | 'pass' | null;
  periodEnd: number | null;
  cancelAtPeriodEnd: boolean;
}

function planInfoOf(account: AccountInfo): PlanInfo {
  return {
    product: account.product === 'pass' ? 'pass' : account.product === 'monthly' ? 'monthly' : null,
    periodEnd:
      typeof account.periodEnd === 'number' && Number.isFinite(account.periodEnd) ? account.periodEnd : null,
    cancelAtPeriodEnd: account.cancelAtPeriodEnd === true
  };
}

function formatDate(ms: number | null): string | null {
  if (ms === null) return null;
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(ms));
}

function daysUntil(ms: number | null): number | null {
  if (ms === null) return null;
  return Math.max(0, Math.ceil((ms - Date.now()) / 86_400_000));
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
  const [chosen, setChosen] = useState<'monthly' | 'pass' | null>('monthly');
  const [prices, setPrices] = useState<Prices>({ currency: 'USD', monthly: 699, pass: 1499 });
  const [status, setStatus] = useState('');
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pro, setPro] = useState(false);
  const [justPaid, setJustPaid] = useState(false);
  const [planInfo, setPlanInfo] = useState<PlanInfo>({ product: null, periodEnd: null, cancelAtPeriodEnd: false });
  const [waiting, setWaiting] = useState(false);
  const [pending, setPending] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const pollStop = useRef(false);
  const pollToken = useRef<string | null>(null);
  const rechecking = useRef(false);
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

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const token = await accessToken();
      if (!token || cancelled) return;
      try {
        const account = await fetch('/api/account', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store'
        });
        if (!account.ok || cancelled) return;
        const body = (await account.json()) as AccountInfo;
        if (cancelled) return;
        if (body.plan === 'pro') {
          setPro(true);
          setPlanInfo(planInfoOf(body));
          setPending(false);
          setWaiting(false);
          return;
        }

        // Webhooks can be delayed or unreachable. Reconcile against Razorpay so
        // a payment that already succeeded still activates Pro.
        const reconciled = await fetch('/api/billing/reconcile', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` }
        });
        if (!reconciled.ok || cancelled) return;
        const result = (await reconciled.json()) as AccountInfo;
        if (!cancelled && result.plan === 'pro') {
          setPro(true);
          setPlanInfo(planInfoOf(result));
        }
      } catch {
        // The upgrade UI still works if the account check fails.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const activatePro = useCallback(async (account: AccountInfo) => {
    pollStop.current = true;
    setPro(true);
    setPlanInfo(planInfoOf(account));
    setPending(false);
    setWaiting(false);
    setError(false);
    setStatus('');
    try {
      await messageExtension({ type: 'JD_REFRESH' });
    } catch {
      // The plan is active on the server. The extension syncs again when it opens.
    }
  }, []);

  async function cancelPlan() {
    if (canceling) return;
    const until = formatDate(planInfo.periodEnd);
    const confirmed = window.confirm(
      `Cancel your Monthly subscription?\n\nPro stays active until ${until || 'the end of the current billing period'}, then the account returns to Free.`
    );
    if (!confirmed) return;

    const token = await accessToken();
    if (!token) {
      setError(true);
      setStatus('Sign in from the extension first, then try again.');
      return;
    }

    setCanceling(true);
    setError(false);
    setStatus('');
    try {
      const res = await fetch('/api/billing/cancel', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      });
      const body = (await res.json().catch(() => ({}))) as AccountInfo & { error?: string };
      if (!res.ok) {
        setError(true);
        setStatus(body.error || 'Could not cancel the subscription.');
        return;
      }
      setPlanInfo(planInfoOf(body));
      setJustPaid(false);
      setStatus(
        `Subscription canceled. Pro stays active until ${formatDate(
          typeof body.periodEnd === 'number' ? body.periodEnd : planInfo.periodEnd
        ) || 'the end of the billing period'}.`
      );
      try {
        await messageExtension({ type: 'JD_REFRESH' });
      } catch {
        // The account page will re-check on its next sync.
      }
    } catch {
      setError(true);
      setStatus('Could not cancel the subscription.');
    } finally {
      setCanceling(false);
    }
  }

  const checkPro = useCallback(
    async (token: string): Promise<boolean> => {
      try {
        const account = await fetch('/api/account', {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store'
        });
        if (!account.ok) return false;
        const body = (await account.json()) as AccountInfo;
        if (body.plan !== 'pro') return false;
        await activatePro(body);
        return true;
      } catch {
        return false;
      }
    },
    [activatePro]
  );

  const reconcilePro = useCallback(
    async (token: string): Promise<boolean> => {
      try {
        const res = await fetch('/api/billing/reconcile', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` }
        });
        if (!res.ok) return false;
        const body = (await res.json()) as AccountInfo;
        if (body.plan !== 'pro') return false;
        await activatePro(body);
        return true;
      } catch {
        return false;
      }
    },
    [activatePro]
  );

  async function confirmPayment(token: string, response: RazorpayPaymentResponse) {
    const paymentId = response.razorpay_payment_id || '';
    const signature = response.razorpay_signature || '';
    const orderId = response.razorpay_order_id || '';
    const subscriptionId = response.razorpay_subscription_id || '';

    pollToken.current = token;
    pollStop.current = false;
    setPending(true);
    setWaiting(true);
    setJustPaid(true);
    setStatus('Payment received. Confirming…');

    if (paymentId && signature && (orderId || subscriptionId)) {
      try {
        const res = await fetch('/api/billing/confirm', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({ paymentId, orderId, subscriptionId, signature })
        });
        if (res.ok) {
          const body = (await res.json()) as AccountInfo;
          if (body.plan === 'pro') {
            await activatePro(body);
            return;
          }
        }
      } catch {
        // Fall through to reconciliation and polling.
      }
    }

    if (await reconcilePro(token)) return;
    await pollPro(token);
  }

  async function pollPro(token: string) {
    pollToken.current = token;
    pollStop.current = false;
    setPending(true);
    setWaiting(true);
    setJustPaid(true);
    setStatus('Payment received. Activating Pro…');

    // Poll quickly for three minutes, then keep checking on focus and every 30s.
    const deadline = Date.now() + 3 * 60 * 1000;
    while (!pollStop.current && Date.now() < deadline) {
      if (await checkPro(token)) return;
      if (pollStop.current) return;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    if (pollStop.current) return;
    setWaiting(false);
    setError(false);
    setStatus(
      'Payment received. Confirmation is taking longer than usual — Pro will activate automatically as soon as it clears. You can close this tab.'
    );
  }

  // Re-check when the tab regains focus, and slowly while it stays open, so a
  // delayed webhook still unlocks Pro without asking the user to reload anything.
  useEffect(() => {
    if (!pending || pro) return;
    let cancelled = false;

    const recheck = async () => {
      if (cancelled || document.visibilityState === 'hidden') return;
      const token = pollToken.current;
      if (!token || pollStop.current || rechecking.current) return;
      rechecking.current = true;
      try {
        if (!(await checkPro(token))) await reconcilePro(token);
      } finally {
        rechecking.current = false;
      }
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') void recheck();
    };

    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(onVisible, 30000);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }, [pending, pro, checkPro, reconcilePro]);

  useEffect(() => {
    return () => {
      pollStop.current = true;
    };
  }, []);

  function selectPlan(product: 'monthly' | 'pass') {
    if (busy || pending) return;
    setChosen(product);
    setError(false);
    setStatus('');
  }

  async function buy(product: 'monthly' | 'pass') {
    setBusy(true);
    setError(false);
    setChosen(product);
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
          handler(response: RazorpayPaymentResponse) {
            void confirmPayment(token, response || {});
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
  const chosenPrice = chosen === 'monthly' ? monthlyPrice : chosen === 'pass' ? passPrice : null;
  const activeProduct = planInfo.product || chosen;
  const activePlanName = activeProduct === 'pass' ? '90-day pass' : activeProduct === 'monthly' ? 'Monthly plan' : 'Pro plan';
  const activeEndsAt = formatDate(planInfo.periodEnd);
  const activeDateLabel = planInfo.cancelAtPeriodEnd
    ? 'Access ends'
    : activeProduct === 'pass'
      ? 'Expires'
      : 'Next billing';
  const canCancel = activeProduct === 'monthly' && !planInfo.cancelAtPeriodEnd;
  const endsInDays = daysUntil(planInfo.periodEnd);
  const accessRemaining = !activeEndsAt
    ? 'until the end of the period'
    : endsInDays === null
      ? `until ${activeEndsAt}`
      : endsInDays <= 0
        ? `until the end of today (${activeEndsAt})`
        : `for ${endsInDays} more day${endsInDays === 1 ? '' : 's'}, until ${activeEndsAt}`;

  return (
    <>
      <h1>{pro ? "You're on Pro" : 'Upgrade'}</h1>
      {pro ? (
        <div className="pro-success" role="status" aria-live="polite">
          <span className="pro-success-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="m5 12.5 4.2 4.2L19 7" />
            </svg>
          </span>
          <div className="pro-success-copy">
            <strong>{justPaid ? 'Payment successful — Pro is active' : 'Pro is active'}</strong>
            <p>
              {justPaid
                ? 'Unlimited company checks and job-list badges are unlocked. The extension updated automatically, so there is nothing to reload.'
                : 'Unlimited company checks and job-list badges are unlocked on this account.'}
            </p>
            <div className="pro-plan">
              <span className="pro-plan-tag">Current plan</span>
              <span className="pro-plan-name">{activePlanName}</span>
              {activeEndsAt && (
                <span className="pro-plan-date">
                  {activeDateLabel}: {activeEndsAt}
                </span>
              )}
            </div>
            {activeProduct === 'monthly' && (
              <div className="pro-cancel">
                {canCancel ? (
                  <button type="button" className="cancel-plan" disabled={canceling} onClick={cancelPlan}>
                    {canceling ? 'Canceling…' : 'Cancel subscription'}
                  </button>
                ) : (
                  <p className="pro-cancel-note">
                    Cancelled — it will not renew. Pro stays active {accessRemaining}.
                  </p>
                )}
              </div>
            )}
            <p className={error ? 'status error pro-status' : 'status pro-status'} aria-live="polite">
              {status}
            </p>
          </div>
        </div>
      ) : (
        <>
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
              className={chosen === 'monthly' ? 'plan-option chosen' : 'plan-option'}
              aria-pressed={chosen === 'monthly'}
              disabled={busy || pending}
              onClick={() => selectPlan('monthly')}
            >
              <span className="plan-option-name">
                {monthlyPrice ? `Monthly · ${monthlyPrice}` : 'Monthly subscription'}
              </span>
              {chosen === 'monthly' && (
                <span className="plan-check" aria-label="Selected">
                  <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m5 12.5 4.2 4.2L19 7" />
                  </svg>
                </span>
              )}
            </button>
            <button
              type="button"
              className={chosen === 'pass' ? 'plan-option chosen' : 'plan-option'}
              aria-pressed={chosen === 'pass'}
              disabled={busy || pending}
              onClick={() => selectPlan('pass')}
            >
              <span className="plan-option-name">{passPrice ? `90-day pass · ${passPrice}` : '90-day pass'}</span>
              {chosen === 'pass' && (
                <span className="plan-check" aria-label="Selected">
                  <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m5 12.5 4.2 4.2L19 7" />
                  </svg>
                </span>
              )}
            </button>
            <button
              type="button"
              className="primary proceed"
              disabled={busy || pending || !chosen}
              onClick={() => chosen && buy(chosen)}
            >
              {busy
                ? 'Starting checkout…'
                : pending
                  ? 'Confirming payment…'
                  : chosenPrice
                    ? `Proceed to payment · ${chosenPrice}`
                    : 'Proceed to payment'}
            </button>
          </div>
          <p className={error ? 'status error' : waiting ? 'status working' : 'status'} aria-live="polite">
            {status}
          </p>
        </>
      )}
    </>
  );
}
