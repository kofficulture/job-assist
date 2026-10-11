import { NextRequest, NextResponse } from 'next/server';
import { fetchCompanyDiligence, RateLimitError } from '@/lib/diligence';
import { SerperError } from '@/lib/reviews';

export const dynamic = 'force-dynamic';

const MAX_NAME_LENGTH = 120;

function clientIp(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0]?.trim() || 'local';
  return req.headers.get('x-real-ip') ?? 'local';
}

/**
 * GET /api/company/diligence?name=[companyName]
 *
 * Reviews + layoff classification in one response, served from a 14-day Redis
 * cache when available. Fresh lookups are rate-limited per IP.
 */
export async function GET(req: NextRequest) {
  const rawName = req.nextUrl.searchParams.get('name');
  const companyName = rawName?.replace(/\s+/g, ' ').trim() ?? '';

  if (!companyName) {
    return NextResponse.json({ error: 'Missing required query parameter "name"' }, { status: 400 });
  }
  if (companyName.length > MAX_NAME_LENGTH) {
    return NextResponse.json(
      { error: `Query parameter "name" must be at most ${MAX_NAME_LENGTH} characters` },
      { status: 400 }
    );
  }

  try {
    const result = await fetchCompanyDiligence(companyName, clientIp(req));
    return NextResponse.json(result);
  } catch (error: unknown) {
    if (error instanceof RateLimitError) {
      return NextResponse.json(
        {
          error: 'Too many fresh company lookups. Cached results are not limited.',
          limit: error.limit,
          retryAfterSeconds: error.retryAfterSeconds
        },
        { status: 429, headers: { 'Retry-After': String(error.retryAfterSeconds) } }
      );
    }

    if (error instanceof SerperError) {
      console.error('[Diligence API] Serper error:', error.status, error.details);
      return NextResponse.json({ error: error.message }, { status: 502 });
    }

    const message = error instanceof Error ? error.message : 'Unknown error';
    if (message.includes('SERPER_API_KEY')) {
      return NextResponse.json({ error: message }, { status: 500 });
    }

    console.error('[Diligence API] Error:', error);
    return NextResponse.json({ error: 'Internal server error while fetching diligence' }, { status: 500 });
  }
}
