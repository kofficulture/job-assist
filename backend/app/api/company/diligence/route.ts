import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { parseCompanyHints } from '@/lib/company-hints';
import { fetchCompanyDiligence } from '@/lib/diligence';
import { accountErrorResponse, clientIp } from '@/lib/http';
import { SerperError } from '@/lib/reviews';

export const dynamic = 'force-dynamic';

const MAX_NAME_LENGTH = 120;

/**
 * GET /api/company/diligence?name=[companyName]
 *
 * Reviews + layoff classification in one response, served from a 14-day Redis
 * cache when available. Requires a signed-in user. Every lookup of a distinct
 * company counts toward the 5/day free quota, including cache hits; cache misses
 * also count toward the hourly per-IP limit.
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
    const user = await requireUser(req.headers.get('authorization'));
    const hints = parseCompanyHints(req.nextUrl.searchParams);
    const result = await fetchCompanyDiligence(companyName, clientIp(req), user.id, hints);
    return NextResponse.json(result);
  } catch (error: unknown) {
    const handled = accountErrorResponse(error);
    if (handled) return handled;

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
