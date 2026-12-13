const DEFAULT_API = 'http://127.0.0.1:3000';

function el(id) {
  return document.getElementById(id);
}

function hasChromeStorage() {
  return typeof chrome !== 'undefined' && !!chrome.storage?.local;
}

async function load() {
  if (!hasChromeStorage()) return;
  const data = await chrome.storage.local.get(['jaApiBase', 'jdApiBase', 'jaApiToken']);
  const input = el('api-base');
  const token = el('api-token');
  if (input) input.value = data.jaApiBase || data.jdApiBase || DEFAULT_API;
  if (token && typeof data.jaApiToken === 'string') token.value = data.jaApiToken;
}

async function saveSettings() {
  const input = el('api-base');
  const tokenInput = el('api-token');
  const base = (input?.value || DEFAULT_API).trim().replace(/\/$/, '') || DEFAULT_API;
  const token = (tokenInput?.value || '').trim();
  if (hasChromeStorage()) {
    await chrome.storage.local.set({ jaApiBase: base, jaApiToken: token });
  }
  return { base, token };
}

async function testBackend() {
  const status = el('status');
  status.textContent = 'Checking…';
  status.className = 'status pending';
  const { base } = await saveSettings();
  try {
    const res = await JASettings.apiFetch('/api/data/layoffs/meta');
    if (res.status === 401) {
      status.textContent = 'Unauthorized. Paste the API token from the backend terminal or backend/data/api-token.';
      status.className = 'status error';
      return;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const meta = await res.json();
    status.textContent = `Connected. Layoffs data: ${meta.count} records (${meta.generatedAt?.slice(0, 10) || 'unknown'}).`;
    status.className = 'status ok';
  } catch (error) {
    status.textContent = `Could not reach ${base}. Start the backend: cd backend && npm run dev`;
    status.className = 'status error';
  }
}

async function refreshLayoffs() {
  const status = el('layoffs-status');
  status.textContent = 'Downloading…';
  status.className = 'status pending';
  await saveSettings();
  try {
    const res = await JASettings.apiFetch('/api/data/layoffs/refresh', { method: 'POST' });
    const body = await res.json();
    if (res.status === 401) throw new Error('Unauthorized. Paste the API token into Settings.');
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    status.textContent = `Updated ${body.count} records (${body.dateRange?.end || ''}).`;
    status.className = 'status ok';
  } catch (error) {
    status.textContent = error.message || 'Refresh failed';
    status.className = 'status error';
  }
}

document.getElementById('save')?.addEventListener('click', testBackend);
document.getElementById('refresh-layoffs')?.addEventListener('click', refreshLayoffs);

load();
if (hasChromeStorage()) testBackend();
