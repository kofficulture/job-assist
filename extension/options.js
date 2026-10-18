const summary = document.getElementById('summary');
const primary = document.getElementById('primary');
const secondary = document.getElementById('secondary');

function quotaLine(account) {
  if (!account || account.plan !== 'pro') {
    const used = account?.quotaUsed || 0;
    const limit = account?.quotaLimit || 5;
    return `Free. ${used} of ${limit} companies used today. Job-list badges stay locked.`;
  }
  const until = account.periodEnd
    ? new Date(account.periodEnd).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
    : '';
  const product = account.product === 'pass' ? '90-day pass' : 'Monthly';
  return until ? `${product}. Pro until ${until}.` : 'Pro is active.';
}

async function render() {
  const data = await chrome.storage.local.get('jdAccount');
  const session = await JDSession.read();
  const account = data.jdAccount;

  if (!session) {
    summary.textContent = 'Sign in to check companies. A free account can look up 5 companies a day. The job list stays locked until you upgrade.';
    primary.hidden = false;
    primary.textContent = 'Sign in with Google';
    primary.onclick = async () => {
      primary.disabled = true;
      summary.textContent = 'Continue with Google in the browser tab. This page updates when that finishes.';
      const result = await JDSession.signIn();
      primary.disabled = false;
      if (!result || !result.ok) summary.textContent = (result && result.error) || 'Sign-in did not finish.';
    };
    secondary.hidden = true;
    return;
  }

  const email = account?.email ? `${account.email}. ` : '';
  summary.textContent = email + quotaLine(account);
  primary.hidden = account?.plan === 'pro';
  primary.textContent = 'Upgrade';
  primary.onclick = () => JDSession.openBilling();
  secondary.hidden = false;
  secondary.onclick = async () => {
    await JDSession.clear();
    render();
  };
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.jdAccount || changes.jdSession)) render();
});

JDSession.syncAccount().finally(render);
