/**
 * Signed-in session shared by the side panel, options page, and content script.
 * Tokens stay in chrome.storage. The backend is the only place that talks to Supabase.
 */

(function () {
  const JD_API_BASE = 'http://localhost:3000';

  globalThis.JDSession = {
  API_BASE: JD_API_BASE,

  async read() {
    const data = await chrome.storage.local.get('jdSession');
    return data.jdSession || null;
  },

  async save(message) {
    const accessToken = String(message.accessToken || '');
    const refreshToken = String(message.refreshToken || '');
    const expiresAt = Number(message.expiresAt);
    if (!accessToken || !refreshToken || !Number.isFinite(expiresAt)) return false;
    await chrome.storage.local.set({
      jdSession: { accessToken, refreshToken, expiresAt }
    });
    await this.syncAccount();
    return true;
  },

  async clear() {
    await chrome.storage.local.remove('jdSession');
    await chrome.storage.local.set({ jdAccount: { plan: 'free' } });
  },

  async refresh(session) {
    try {
      const res = await fetch(JD_API_BASE + '/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: session.refreshToken })
      });
      if (!res.ok) {
        await this.clear();
        return null;
      }
      const data = await res.json();
      if (!data.accessToken || !data.refreshToken) {
        await this.clear();
        return null;
      }
      await chrome.storage.local.set({
        jdSession: {
          accessToken: data.accessToken,
          refreshToken: data.refreshToken,
          expiresAt: data.expiresAt
        }
      });
      return data.accessToken;
    } catch {
      return session.accessToken || null;
    }
  },

  async accessToken() {
    const session = await this.read();
    if (!session?.accessToken || !session.refreshToken) return null;
    if (session.expiresAt > Date.now() + 60 * 1000) return session.accessToken;
    return this.refresh(session);
  },

  async syncAccount() {
    const token = await this.accessToken();
    if (!token) {
      await chrome.storage.local.set({ jdAccount: { plan: 'free' } });
      return null;
    }
    try {
      const res = await fetch(JD_API_BASE + '/api/account', {
        headers: { Authorization: 'Bearer ' + token }
      });
      if (res.status === 401) {
        await this.clear();
        return null;
      }
      if (!res.ok) return null;
      const data = await res.json();
      const account = {
        plan: data.plan === 'pro' ? 'pro' : 'free',
        product: data.product || null,
        periodEnd: data.periodEnd || null,
        email: data.email || '',
        quotaUsed: data.quota?.used ?? 0,
        quotaLimit: data.quota?.limit ?? null
      };
      await chrome.storage.local.set({ jdAccount: account });
      return account;
    } catch {
      return null;
    }
  },

  signIn() {
    if (typeof chrome === 'undefined' || !chrome.tabs || !chrome.tabs.create) return;
    chrome.tabs.create({ url: JD_API_BASE + '/login?extensionId=' + chrome.runtime.id });
  },

  openBilling() {
    if (typeof chrome === 'undefined' || !chrome.tabs || !chrome.tabs.create) return;
    chrome.tabs.create({ url: JD_API_BASE + '/billing?extensionId=' + chrome.runtime.id });
  },

  async authorizedFetch(url, options) {
    const token = await this.accessToken();
    if (!token) {
      const error = new Error('Sign in required');
      error.code = 'auth';
      throw error;
    }
    const headers = new Headers(options && options.headers ? options.headers : {});
    headers.set('Authorization', 'Bearer ' + token);
    return fetch(url, Object.assign({}, options, { headers }));
  }
  };
})();
