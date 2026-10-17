import { NextRequest, NextResponse } from 'next/server';
import { supabaseAuthConfig } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/refresh
 * Body: { "refreshToken": "..." }
 * Exchanges a Supabase refresh token. The extension stores the new pair.
 */
export async function POST(req: NextRequest) {
  const config = supabaseAuthConfig();
  if (!config) {
    return NextResponse.json({ error: 'Supabase is not configured.' }, { status: 500 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Expected a JSON body' }, { status: 400 });
  }

  const refreshToken = (body as { refreshToken?: unknown })?.refreshToken;
  if (typeof refreshToken !== 'string' || !refreshToken) {
    return NextResponse.json({ error: 'Body must include refreshToken' }, { status: 400 });
  }

  const response = await fetch(`${config.url}/auth/v1/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: {
      apikey: config.publishableKey,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ refresh_token: refreshToken }),
    cache: 'no-store'
  });

  if (!response.ok) {
    return NextResponse.json({ error: 'Sign in again.', code: 'auth' }, { status: 401 });
  }

  const data = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!data.access_token || !data.refresh_token) {
    return NextResponse.json({ error: 'Sign in again.', code: 'auth' }, { status: 401 });
  }

  const expiresIn = Number(data.expires_in);
  return NextResponse.json({
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresAt: Date.now() + (Number.isFinite(expiresIn) ? expiresIn : 3600) * 1000
  });
}
