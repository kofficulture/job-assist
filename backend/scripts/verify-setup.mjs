import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const envPath = path.resolve(__dirname, '../.env.local');

// 1. Read .env.local
if (!fs.existsSync(envPath)) {
  console.error('❌ .env.local not found at:', envPath);
  process.exit(1);
}

const envContent = fs.readFileSync(envPath, 'utf8');
const env = {};
envContent.split('\n').forEach(line => {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('#')) return;
  const eqIdx = trimmed.indexOf('=');
  if (eqIdx !== -1) {
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    env[key] = val;
  }
});

console.log('====================================================');
console.log('🔍 Checking Milestone 1: Credentials & API Services');
console.log('====================================================\n');

let allPassed = true;

// Check Search API (Google Custom Search or Serper)
async function checkSearchAPI() {
  const serperKey = env.SERPER_API_KEY;
  if (serperKey) {
    try {
      const sRes = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: {
          'X-API-KEY': serperKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ q: 'test' }),
      });
      const data = await sRes.json();
      if (sRes.ok) {
        console.log('✅ [1/3] Search Engine (Serper.dev): CONNECTED successfully!');
        return;
      } else {
        console.log(`❌ [1/3] Serper Error (${sRes.status}):`, data.message || JSON.stringify(data));
      }
    } catch (err) {
      console.log('❌ [1/3] Serper Connection Failed:', err.message);
    }
  }

  const key = env.GOOGLE_SEARCH_API_KEY;
  const cx = env.GOOGLE_SEARCH_ENGINE_ID;

  if (!key || !cx) {
    console.log('⚠️  [1/3] Search API: SKIPPED (Missing SERPER_API_KEY or GOOGLE_SEARCH_API_KEY in .env.local)');
    allPassed = false;
    return;
  }

  try {
    const testUrl = `https://customsearch.googleapis.com/customsearch/v1?key=${encodeURIComponent(key)}&cx=${encodeURIComponent(cx)}&q=test`;
    const res = await fetch(testUrl);
    const data = await res.json();
    if (res.ok) {
      console.log('✅ [1/3] Google Custom Search: CONNECTED successfully!');
    } else {
      console.log(`❌ [1/3] Google Custom Search Error (${res.status}):`, data.error?.message || JSON.stringify(data));
      allPassed = false;
    }
  } catch (err) {
    console.log('❌ [1/3] Google Custom Search Connection Failed:', err.message);
    allPassed = false;
  }
}

// Check Supabase
async function checkSupabase() {
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const pubKey = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !pubKey) {
    console.log('⚠️  [2/3] Supabase: SKIPPED (Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local)');
    allPassed = false;
    return;
  }

  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/auth/v1/health`, {
      headers: {
        'apikey': pubKey,
        'Authorization': `Bearer ${pubKey}`,
      },
    });
    if (res.ok) {
      console.log('✅ [2/3] Supabase (Publishable Key): CONNECTED successfully!');
    } else {
      console.log(`❌ [2/3] Supabase Auth Ping Failed (${res.status})`);
      allPassed = false;
    }

    const secretKey = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
    if (secretKey) {
      const sRes = await fetch(`${url.replace(/\/$/, '')}/auth/v1/health`, {
        headers: {
          'apikey': secretKey,
          'Authorization': `Bearer ${secretKey}`,
        },
      });
      if (sRes.ok) {
        console.log('✅ [2/3] Supabase (Secret Key): CONNECTED successfully!');
      } else {
        console.log(`❌ [2/3] Supabase Secret Key Failed (${sRes.status})`);
        allPassed = false;
      }
    }
  } catch (err) {
    console.log('❌ [2/3] Supabase Connection Failed:', err.message);
    allPassed = false;
  }
}

// Check Upstash Redis
async function checkUpstash() {
  const url = env.UPSTASH_REDIS_REST_URL;
  const token = env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    console.log('⚠️  [3/3] Upstash Redis: SKIPPED (Missing UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN in .env.local)');
    allPassed = false;
    return;
  }

  try {
    const res = await fetch(`${url.replace(/\/$/, '')}/ping`, {
      headers: {
        'Authorization': `Bearer ${token}`,
      },
    });
    const data = await res.json();
    if (res.ok && data.result === 'PONG') {
      console.log('✅ [3/3] Upstash Redis: CONNECTED successfully (PONG)!');
    } else {
      console.log(`❌ [3/3] Upstash Redis Ping Failed:`, JSON.stringify(data));
      allPassed = false;
    }
  } catch (err) {
    console.log('❌ [3/3] Upstash Redis Connection Failed:', err.message);
    allPassed = false;
  }
}

async function run() {
  await checkSearchAPI();
  await checkSupabase();
  await checkUpstash();

  console.log('\n----------------------------------------------------');
  if (allPassed) {
    console.log('🎉 Milestone 1 verification complete! All services ready.');
  } else {
    console.log('ℹ️  Please fill in the missing credentials in backend/.env.local and re-run.');
  }
  console.log('----------------------------------------------------');
}

run();
