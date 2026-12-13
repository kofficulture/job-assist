import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, '../.env.local');

if (!fs.existsSync(envPath)) {
  console.error('❌ .env.local not found at:', envPath);
  process.exit(1);
}

const env = {};
fs.readFileSync(envPath, 'utf8')
  .split('\n')
  .forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx !== -1) {
      env[trimmed.slice(0, eqIdx).trim()] = trimmed.slice(eqIdx + 1).trim();
    }
  });

console.log('Checking Serper API key...\n');
const serperKey = env.SERPER_API_KEY;
if (!serperKey) {
  console.log('⚠️  Add SERPER_API_KEY to backend/.env.local');
  process.exit(1);
}

try {
  const res = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'X-API-KEY': serperKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: 'test' })
  });
  if (res.ok) {
    console.log('✅ Serper.dev: connected');
  } else {
    const data = await res.json().catch(() => ({}));
    console.log('❌ Serper error:', data.message || res.status);
    process.exit(1);
  }
} catch (err) {
  console.log('❌ Serper connection failed:', err.message);
  process.exit(1);
}

console.log('\n✅ Ready. Run: cd backend && npm run dev');