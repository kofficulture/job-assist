import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { fetchCompanyBadges } from '@/lib/diligence';
import { accountErrorResponse, clientIp } from '@/lib/http';
import { SerperError } from '@/lib/reviews';

export const dynamic = 'force-dynamic';

const MAX_NAMES = 40;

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
    const user = await requireUser(req.headers.get('authorization'));
    const result = await fetchCompanyBadges(names, clientIp(req), user.id);
    return NextResponse.json(result);
  } catch (error: unknown) {
    const handled = accountErrorResponse(error);
    if (handled) return handled;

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
