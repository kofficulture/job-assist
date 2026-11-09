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
    try {
      await this.syncAccount({ deep: true });
    } catch {
      // The session is stored. A failed account refresh can be retried.
    }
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

  /**
   * Refresh the stored plan. `deep: true` re-checks the provider and clears an
   * expired subscription/pass, so it runs on login and when the panel opens.
   */
  async syncAccount(options) {
    const token = await this.accessToken();
    if (!token) {
      await chrome.storage.local.set({ jdAccount: { plan: 'free' } });
      return null;
    }
    try {
      let res = options && options.deep
        ? await fetch(JD_API_BASE + '/api/billing/sync', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + token }
          })
        : await fetch(JD_API_BASE + '/api/account', {
            headers: { Authorization: 'Bearer ' + token }
          });
      if (options && options.deep && res.status >= 500) {
        // Sync is best-effort. A normal account read still refreshes the plan.
        res = await fetch(JD_API_BASE + '/api/account', {
          headers: { Authorization: 'Bearer ' + token }
        });
      }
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
        cancelAtPeriodEnd: Boolean(data.cancelAtPeriodEnd),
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

  async signIn() {
    if (typeof chrome === 'undefined' || !chrome.tabs || !chrome.tabs.create) {
      return { ok: false, error: 'Sign-in has to open in a browser tab.' };
    }
    const handoff = crypto.randomUUID();
    const started = await this.read();
    await chrome.tabs.create({
      url: JD_API_BASE + '/login?extensionId=' + chrome.runtime.id + '&handoff=' + handoff
    });
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const current = await this.read();
      if (current?.accessToken && current.accessToken !== started?.accessToken) return { ok: true };
      try {
        const res = await fetch(JD_API_BASE + '/api/auth/handoff?code=' + handoff);
        if (res.status === 204) continue;
        if (!res.ok) continue;
        const body = await res.json();
        const ok = await this.save(body);
        if (ok) return { ok: true };
      } catch {
        // Keep waiting. The sign-in tab may still be on Google.
      }
    }
    return { ok: false, error: 'Sign-in timed out. Finish Google in the browser tab, then try again.' };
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
