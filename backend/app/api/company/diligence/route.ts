import { NextRequest, NextResponse } from 'next/server';
import { parseCompanyHints } from '@/lib/company-hints';
import { fetchCompanyDiligence } from '@/lib/diligence';
import { requireApiToken } from '@/lib/http';
import { SerperError } from '@/lib/reviews';

export const dynamic = 'force-dynamic';

const MAX_NAME_LENGTH = 120;

/**
 * GET /api/company/diligence?name=[companyName]
 *
 * Reviews + layoff classification in one response, SQLite-cached for 14 days.
 */
export async function GET(req: NextRequest) {
  const denied = requireApiToken(req);
  if (denied) return denied;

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
    const hints = parseCompanyHints(req.nextUrl.searchParams);
    const result = await fetchCompanyDiligence(companyName, hints);
    return NextResponse.json(result);
  } catch (error: unknown) {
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