import { NextRequest, NextResponse } from 'next/server';
import { googleSignInEnabled, supabaseAuthConfig } from '@/lib/auth';

export const dynamic = 'force-dynamic';

function allowedRedirect(value: string | null, origin: string): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.origin === origin && url.pathname === '/auth/callback';
  } catch {
    return false;
  }
}

/**
 * GET /api/auth/start
 * Returns the Supabase Google authorize URL. The browser navigates there.
 */
export async function GET(req: NextRequest) {
  const config = supabaseAuthConfig();
  if (!config) {
    return NextResponse.json({ error: 'Supabase is not configured.' }, { status: 500 });
  }
  if (!(await googleSignInEnabled())) {
    return NextResponse.json(
      {
        error:
          'Google sign-in is not enabled yet. In Supabase, open Authentication → Providers → Google, and add http://localhost:3000/auth/callback to the redirect allow list.'
      },
      { status: 503 }
    );
  }

  const requested = req.nextUrl.searchParams.get('redirect');
  const redirectTo = allowedRedirect(requested, req.nextUrl.origin)
    ? requested
    : `${req.nextUrl.origin}/auth/callback`;
  const url = new URL(`${config.url}/auth/v1/authorize`);
  url.searchParams.set('provider', 'google');
  url.searchParams.set('redirect_to', redirectTo);
  url.searchParams.set('apikey', config.publishableKey);
  return NextResponse.json({ url: url.toString() });
}
