import { NextRequest, NextResponse } from 'next/server';
import { fetchCompanyBadges } from '@/lib/diligence';
import { requireApiToken } from '@/lib/http';
import { SerperError } from '@/lib/reviews';

export const dynamic = 'force-dynamic';

const MAX_NAMES = 40;

/**
 * POST /api/company/badges
 * Body: { "names": ["Nielsen", "Wipro"] }
 */
export async function POST(req: NextRequest) {
  const denied = requireApiToken(req);
  if (denied) return denied;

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
    const result = await fetchCompanyBadges(names);
    return NextResponse.json(result);
  } catch (error: unknown) {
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