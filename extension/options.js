const DEFAULT_API = 'http://127.0.0.1:3000';

function el(id) {
  return document.getElementById(id);
}

async function load() {
  const data = await chrome.storage.local.get(['jaApiBase', 'jdApiBase']);
  const input = el('api-base');
  if (input) input.value = data.jaApiBase || data.jdApiBase || DEFAULT_API;
}

async function saveApiBase() {
  const input = el('api-base');
  const value = (input?.value || DEFAULT_API).trim().replace(/\/$/, '') || DEFAULT_API;
  await chrome.storage.local.set({ jaApiBase: value });
  return value;
}

async function testBackend() {
  const status = el('status');
  status.textContent = 'Checking…';
  status.className = 'status pending';
  const base = await saveApiBase();
  try {
    const res = await fetch(`${base}/api/data/layoffs/meta`);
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
  const base = await saveApiBase();
  try {
    const res = await fetch(`${base}/api/data/layoffs/refresh`, { method: 'POST' });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    status.textContent = `Updated ${body.count} records (${body.dateRange?.end || ''}).`;
    status.className = 'status ok';
  } catch (error) {
    status.textContent = error.message || 'Refresh failed';
    status.className = 'status error';
  }
}

document.getElementById('save')?.addEventListener('click', async () => {
  await saveApiBase();
  await testBackend();
});

document.getElementById('refresh-layoffs')?.addEventListener('click', refreshLayoffs);

load();
testBackend();