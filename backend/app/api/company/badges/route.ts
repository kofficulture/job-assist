import { NextRequest, NextResponse } from 'next/server';
import { fetchCompanyBadges, RateLimitError } from '@/lib/diligence';
import { SerperError } from '@/lib/reviews';

export const dynamic = 'force-dynamic';

const MAX_NAMES = 40;

function clientIp(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0]?.trim() || 'local';
  return req.headers.get('x-real-ip') ?? 'local';
}

/**
 * POST /api/company/badges
 * Body: { "names": ["Nielsen", "Wipro"] }
 *
 * Compact AmbitionBox rating, Glassdoor rating, and layoff status for the job
 * feed. Shares the diligence cache. Uncached names are fetched a few at a time.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Expected a JSON body' }, { status: 400 });
  }

  const names = (body as { names?: unknown })?.names;
  if (!Array.isArray(names) || names.some((name) => typeof name !== 'string')) {
    return NextResponse.json({ error: 'Body must be { "names": string[] }' }, { status: 400 });
  }
  if (names.length > MAX_NAMES) {
    return NextResponse.json({ error: `At most ${MAX_NAMES} names per request` }, { status: 400 });
  }

  try {
    const result = await fetchCompanyBadges(names, clientIp(req));
    return NextResponse.json(result);
  } catch (error: unknown) {
    if (error instanceof RateLimitError) {
      return NextResponse.json(
        {
          error: 'Too many fresh company lookups. Cached results are not limited.',
          limit: error.limit,
          retryAfterSeconds: error.retryAfterSeconds,
          results: [],
          limited: true
        },
        { status: 429, headers: { 'Retry-After': String(error.retryAfterSeconds) } }
      );
    }

    if (error instanceof SerperError) {
      console.error('[Badges API] Serper error:', error.status, error.details);
      return NextResponse.json({ error: error.message }, { status: 502 });
    }

    const message = error instanceof Error ? error.message : 'Unknown error';
    if (message.includes('SERPER_API_KEY')) {
      return NextResponse.json({ error: message }, { status: 500 });
    }

    console.error('[Badges API] Error:', error);
    return NextResponse.json({ error: 'Internal server error while fetching badges' }, { status: 500 });
  }
}
