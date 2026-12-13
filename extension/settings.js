/**
 * Local backend URL and per-machine API token.
 */

(function () {
  const DEFAULT_API = 'http://127.0.0.1:3000';
  const STORAGE_API_KEY = 'jaApiBase';
  const LEGACY_API_KEY = 'jdApiBase';
  const STORAGE_TOKEN_KEY = 'jaApiToken';

  async function readBase() {
    const data = await chrome.storage.local.get([STORAGE_API_KEY, LEGACY_API_KEY]);
    let raw = typeof data[STORAGE_API_KEY] === 'string' ? data[STORAGE_API_KEY].trim() : '';
    if (!raw && typeof data[LEGACY_API_KEY] === 'string') {
      raw = data[LEGACY_API_KEY].trim();
      if (raw) {
        await chrome.storage.local.set({ [STORAGE_API_KEY]: raw });
      }
    }
    return (raw || DEFAULT_API).replace(/\/$/, '');
  }

  async function readToken() {
    const data = await chrome.storage.local.get(STORAGE_TOKEN_KEY);
    return typeof data[STORAGE_TOKEN_KEY] === 'string' ? data[STORAGE_TOKEN_KEY].trim() : '';
  }

  globalThis.JASettings = {
    defaultApiBase: DEFAULT_API,

    async apiBase() {
      return readBase();
    },

    async apiFetch(path, init) {
      const base = await readBase();
      const token = await readToken();
      const url = path.startsWith('http') ? path : base + (path.startsWith('/') ? path : `/${path}`);
      const headers = new Headers(init && init.headers);
      if (token) headers.set('Authorization', `Bearer ${token}`);
      return fetch(url, { ...init, headers });
    }
  };
})();