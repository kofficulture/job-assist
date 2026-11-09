import { NextRequest, NextResponse } from 'next/server';
import { AuthError } from './auth';
import { QuotaError, QuotaUnavailableError, RateLimitError } from './quota';

export function clientIp(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0]?.trim() || 'local';
  return req.headers.get('x-real-ip') ?? 'local';
}

/** Maps auth and quota failures. Returns null for anything the route should handle itself. */
export function accountErrorResponse(error: unknown): NextResponse | null {
  if (error instanceof AuthError) {
    return NextResponse.json({ error: 'Sign in required.', code: 'auth' }, { status: 401 });
  }

  if (error instanceof QuotaError) {
    return NextResponse.json(
      {
        error: 'Daily company limit reached. Companies already checked today stay free. It resets at midnight UTC.',
        code: 'daily_quota',
        limit: error.limit,
        retryAfterSeconds: error.retryAfterSeconds
      },
      { status: 429, headers: { 'Retry-After': String(error.retryAfterSeconds) } }
    );
  }

  if (error instanceof QuotaUnavailableError) {
    return NextResponse.json(
      { error: 'Company lookups are paused. Try again shortly.', code: 'quota_unavailable' },
      { status: 503 }
    );
  }

  if (error instanceof RateLimitError) {
    return NextResponse.json(
      {
        error: 'Too many fresh company lookups. Cached results are not limited.',
        code: 'hourly_limit',
        limit: error.limit,
        retryAfterSeconds: error.retryAfterSeconds
      },
      { status: 429, headers: { 'Retry-After': String(error.retryAfterSeconds) } }
    );
  }

  return null;
}
