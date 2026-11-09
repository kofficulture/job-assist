const PLANS = [
  {
    id: 'free',
    name: 'Free',
    period: 'forever',
    tagline: 'Look up a few companies before you apply.',
    features: ['5 company checks a day', 'AmbitionBox and Glassdoor ratings', 'Layoff status and news', 'Recently viewed list'],
    foot: 'Job-list badges stay locked.'
  },
  {
    id: 'monthly',
    name: 'Monthly',
    period: 'per month',
    tagline: 'For a job search that runs for a few months.',
    features: ['Unlimited company checks', 'Job-list badges on LinkedIn', 'Renews monthly'],
    foot: 'Renews every month until you cancel.'
  },
  {
    id: 'pass',
    name: '90-day pass',
    period: 'one-time',
    tagline: 'For one focused push, without a subscription.',
    features: ['Unlimited company checks', 'Job-list badges on LinkedIn', '90 days from purchase', 'No subscription'],
    foot: 'Ends automatically. Nothing to cancel.'
  }
];

const REGIONS = [
  ['IN', 'India'],
  ['US', 'United States'],
  ['GB', 'United Kingdom'],
  ['CA', 'Canada'],
  ['AU', 'Australia'],
  ['SG', 'Singapore'],
  ['AE', 'United Arab Emirates'],
  ['DE', 'Germany']
];

const USD_PRICES = { currency: 'USD', monthly: 699, pass: 1499 };

let account = null;
let signedIn = false;
let selected = 'monthly';
let region = defaultCountry();
let prices = { ...USD_PRICES, loading: false };
let priceRequest = 0;
let loadedRegion = null;
let renderSeq = 0;

function el(id) {
  return document.getElementById(id);
}

function defaultCountry() {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  if (zone === 'Asia/Kolkata' || zone === 'Asia/Calcutta') return 'IN';
  return 'US';
}

function isPro() {
  return account?.plan === 'pro';
}

function formatMoney(minor, currency) {
  if (minor === null || minor === undefined || !Number.isFinite(minor)) return '—';
  const locale = currency === 'INR' ? 'en-IN' : 'en-US';
  const whole = minor % 100 === 0;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: whole ? 0 : 2
  }).format(minor / 100);
}

function planPrice(plan) {
  if (plan.id === 'free') return formatMoney(0, prices.currency);
  if (prices.loading && prices.currency === 'INR') return '…';
  return formatMoney(prices[plan.id], prices.currency);
}

function renderPrices() {
  for (const card of el('plans').children) {
    const plan = PLANS.find((item) => item.id === card.dataset.plan);
    const amount = card.querySelector('.plan-price strong');
    if (plan && amount) amount.textContent = planPrice(plan);
  }

  const note = el('price-note');
  if (!note) return;
  if (prices.currency === 'INR') {
    note.textContent =
      prices.loading || prices.monthly === null || prices.pass === null
        ? 'India is billed in INR with Razorpay. The exact amount is confirmed at checkout.'
        : 'India is billed in INR with Razorpay. Tax may apply at checkout.';
  } else {
    note.textContent = 'Billed in USD with Paddle. Tax is added at checkout.';
  }
}

async function loadPrices(regionCode) {
  const seq = ++priceRequest;
  const fallback = regionCode === 'IN' ? { currency: 'INR', monthly: null, pass: null } : { ...USD_PRICES };
  prices = { ...fallback, loading: true };
  renderPrices();

  try {
    const res = await fetch(`${JDSession.API_BASE}/api/billing/prices?country=${encodeURIComponent(regionCode)}`);
    if (seq !== priceRequest) return;
    if (!res.ok) throw new Error('prices unavailable');
    const data = await res.json();
    if (seq !== priceRequest) return;
    prices = {
      currency: data.currency === 'INR' ? 'INR' : 'USD',
      monthly: Number.isFinite(data.monthly) ? data.monthly : null,
      pass: Number.isFinite(data.pass) ? data.pass : null,
      loading: false
    };
  } catch {
    if (seq !== priceRequest) return;
    prices = { ...fallback, loading: false };
  }
  renderPrices();
}

function syncPrices() {
  if (loadedRegion === region) return;
  loadedRegion = region;
  loadPrices(region);
}

function installRegions() {
  const select = el('region');
  if (!select) return;
  for (const [code, name] of REGIONS) {
    const option = document.createElement('option');
    option.value = code;
    option.textContent = name;
    select.appendChild(option);
  }
  select.value = region;
  select.addEventListener('change', () => {
    region = select.value;
    loadedRegion = region;
    chrome.storage.local.set({ jdRegion: region });
    loadPrices(region);
  });
}

function formatDate(timestamp) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function daysUntil(timestamp) {
  const ms = Number(timestamp);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.max(0, Math.ceil((ms - Date.now()) / 86400000));
}

function proNote() {
  const until = formatDate(account?.periodEnd);
  const product = account?.product === 'pass' ? '90-day pass' : 'Monthly plan';
  if (account?.cancelAtPeriodEnd) {
    const days = daysUntil(account?.periodEnd);
    const countdown =
      days === null ? '' : days <= 0 ? ' (ends today)' : ` (in ${days} day${days === 1 ? '' : 's'})`;
    return until
      ? `${product} ends ${until}${countdown}. It will not renew.`
      : `${product} is cancelled and will not renew.`;
  }
  return until ? `${product} active until ${until}.` : `${product} is active.`;
}

function renderUsage() {
  const pro = isPro();
  const used = Number(account?.quotaUsed || 0);
  const limit = pro ? null : Number(account?.quotaLimit || 5);
  const count = el('usage-count');
  const meter = el('meter');
  const fill = el('meter-fill');
  const note = el('usage-note');

  if (pro) {
    count.textContent = 'Unlimited checks';
    meter.setAttribute('aria-valuemax', '1');
    meter.setAttribute('aria-valuenow', '1');
    fill.style.width = '100%';
    fill.classList.remove('full');
    note.textContent = proNote();
    return;
  }

  count.textContent = `${used} of ${limit} checks`;
  meter.setAttribute('aria-valuemax', String(limit));
  meter.setAttribute('aria-valuenow', String(Math.min(used, limit)));
  const pct = limit > 0 ? Math.max(0, Math.min(100, (used / limit) * 100)) : 0;
  fill.style.width = `${pct}%`;
  fill.classList.toggle('full', used >= limit);
  note.textContent =
    used >= limit ? 'Daily limit reached. It resets at midnight UTC.' : 'Free checks reset at midnight UTC.';
}

function renderSubscriptionActions() {
  const actions = el('subscription-actions');
  const cancel = el('cancel');
  const note = el('cancel-note');
  if (!actions || !cancel || !note) return;

  const monthly = isPro() && account?.product !== 'pass' && !account?.cancelAtPeriodEnd;
  actions.hidden = !monthly;
  if (!monthly) {
    note.textContent = '';
    return;
  }

  cancel.hidden = false;
  cancel.disabled = false;
  cancel.textContent = 'Cancel subscription';
  note.className = 'note';
  note.textContent = '';
}

function planCard(plan, current, selectable) {
  const card = document.createElement('button');
  card.type = 'button';
  card.className = 'plan';
  card.dataset.plan = plan.id;
  card.setAttribute('aria-pressed', 'false');
  if (current) {
    card.classList.add('current');
    card.setAttribute('aria-current', 'true');
  }
  card.disabled = !selectable;

  const head = document.createElement('span');
  head.className = 'plan-head';
  const name = document.createElement('span');
  name.className = 'plan-name';
  name.textContent = plan.name;
  head.appendChild(name);

  const flagText = current ? 'Current plan' : plan.id === 'monthly' && signedIn && !isPro() ? 'Most popular' : '';
  if (flagText) {
    const flag = document.createElement('span');
    flag.className = 'plan-flag';
    flag.textContent = flagText;
    head.appendChild(flag);
  }
  card.appendChild(head);

  const price = document.createElement('span');
  price.className = 'plan-price';
  const amount = document.createElement('strong');
  amount.textContent = planPrice(plan);
  const period = document.createElement('span');
  period.textContent = plan.period;
  price.append(amount, period);
  card.appendChild(price);

  const tagline = document.createElement('span');
  tagline.className = 'plan-tagline';
  tagline.textContent = plan.tagline;
  card.appendChild(tagline);

  const features = document.createElement('span');
  features.className = 'plan-features';
  for (const feature of plan.features) {
    const row = document.createElement('span');
    row.textContent = feature;
    features.appendChild(row);
  }
  card.appendChild(features);

  if (plan.foot) {
    const foot = document.createElement('span');
    foot.className = 'plan-foot';
    foot.textContent = plan.foot;
    card.appendChild(foot);
  }

  if (selectable) {
    card.addEventListener('click', () => selectPlan(plan.id));
  }
  return card;
}

function renderPlans() {
  const grid = el('plans');
  if (!grid) return;
  grid.replaceChildren();
  grid.classList.toggle('signed-out', !signedIn);

  const pro = isPro();
  const currentId = !signedIn ? null : pro ? (account?.product === 'pass' ? 'pass' : 'monthly') : 'free';
  const canChoose = signedIn && !pro;

  for (const plan of PLANS) {
    const current = plan.id === currentId;
    const selectable = canChoose && plan.id !== 'free' && !current;
    const card = planCard(plan, current, selectable);
    if (selectable && plan.id === selected) {
      card.classList.add('selected');
      card.setAttribute('aria-pressed', 'true');
    }
    grid.appendChild(card);
  }
}

function selectPlan(id) {
  if (!signedIn || isPro() || id === 'free') return;
  selected = id;
  for (const card of el('plans').children) {
    const on = card.dataset.plan === id;
    card.classList.toggle('selected', on);
    card.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  updateCheckout();
}

function updateCheckout() {
  const checkout = el('checkout');
  const primary = el('primary');

  if (!signedIn || isPro()) {
    checkout.hidden = true;
    return;
  }
  checkout.hidden = false;
  primary.hidden = false;
  primary.textContent = selected === 'pass' ? 'Get the 90-day pass' : 'Upgrade to Monthly';
  el('fine').textContent = 'You will confirm the billing details on the next step.';
}

async function render() {
  const seq = ++renderSeq;
  const data = await chrome.storage.local.get(['jdAccount', 'jdRegion']);
  const session = await JDSession.read();
  if (seq !== renderSeq) return;

  account = data.jdAccount || null;
  signedIn = Boolean(session && session.accessToken);
  if (data.jdRegion && REGIONS.some(([code]) => code === data.jdRegion)) region = data.jdRegion;

  const email = account?.email || '';
  el('avatar').textContent = email ? email.charAt(0) : 'J';
  el('sub').textContent = signedIn ? email || 'Signed in' : 'Sign in to see your plan and usage.';

  const badge = el('plan-badge');
  if (signedIn) {
    const pro = isPro();
    badge.hidden = false;
    badge.textContent = pro ? 'Pro' : 'Free';
    badge.classList.toggle('pro', pro);
  } else {
    badge.hidden = true;
  }

  el('usage').hidden = !signedIn;
  if (signedIn) renderUsage();
  renderSubscriptionActions();
  el('signin-card').hidden = signedIn;
  el('secondary').hidden = !signedIn;
  el('foot').hidden = !signedIn;
  el('plans-sub').textContent = !signedIn
    ? 'Sign in to choose a plan.'
    : isPro()
      ? 'Your plan is active. Job-list badges are unlocked.'
      : 'Pick the plan that fits your search.';
  el('region').value = region;

  renderPlans();
  updateCheckout();
  syncPrices();
}

el('signin').addEventListener('click', async () => {
  const button = el('signin');
  const status = el('status');
  button.disabled = true;
  button.textContent = 'Waiting for Google…';
  status.className = 'status';
  status.textContent = 'Continue with Google in the browser tab. This page updates when that finishes.';

  const result = await JDSession.signIn();
  button.disabled = false;
  button.textContent = 'Sign in with Google';

  if (result && result.ok) {
    status.textContent = '';
    await render();
    return;
  }
  status.className = 'status error';
  status.textContent = (result && result.error) || 'Sign-in did not finish.';
});

el('primary').addEventListener('click', () => {
  if (!signedIn || isPro()) return;
  const product = selected === 'pass' ? 'pass' : 'monthly';
  chrome.tabs.create({
    url: `${JDSession.API_BASE}/billing?extensionId=${chrome.runtime.id}&product=${product}&country=${encodeURIComponent(region)}`
  });
});

el('cancel').addEventListener('click', async () => {
  const button = el('cancel');
  const note = el('cancel-note');
  if (!isPro() || account?.product === 'pass' || account?.cancelAtPeriodEnd) return;

  const until = formatDate(account?.periodEnd);
  const confirmed = window.confirm(
    `Cancel your Monthly subscription?\n\nPro stays active until ${until || 'the end of the current billing period'}, then the account returns to Free.`
  );
  if (!confirmed) return;

  button.disabled = true;
  button.textContent = 'Canceling…';
  note.className = 'note';
  note.textContent = '';
  try {
    const res = await JDSession.authorizedFetch(`${JDSession.API_BASE}/api/billing/cancel`, {
      method: 'POST'
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Could not cancel the subscription.');
    await JDSession.syncAccount({ deep: true });
    await render();
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Cancel subscription';
    note.className = 'note error';
    note.textContent = error instanceof Error ? error.message : 'Could not cancel the subscription.';
  }
});

el('secondary').addEventListener('click', async () => {
  el('secondary').disabled = true;
  await JDSession.clear();
  selected = 'monthly';
  el('secondary').disabled = false;
  await render();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.jdAccount || changes.jdSession)) render();
});

installRegions();
render();
JDSession.syncAccount({ deep: true }).finally(render);
