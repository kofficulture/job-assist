import { NextRequest, NextResponse } from 'next/server';
import { parseCompanyHints } from '@/lib/company-hints';
import { requireApiToken } from '@/lib/http';
import { fetchCompanyReviews, SerperError } from '@/lib/reviews';

export const dynamic = 'force-dynamic';

const MAX_NAME_LENGTH = 120;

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
    const result = await fetchCompanyReviews(companyName, hints);
    return NextResponse.json(result);
  } catch (error: unknown) {
    if (error instanceof SerperError) {
      console.error('[Reviews API] Serper error:', error.status, error.details);
      return NextResponse.json({ error: error.message }, { status: 502 });
    }

    const message = error instanceof Error ? error.message : 'Unknown error';
    if (message.includes('SERPER_API_KEY')) {
      return NextResponse.json({ error: message }, { status: 500 });
    }

    console.error('[Reviews API] Error:', error);
    return NextResponse.json({ error: 'Internal server error while fetching reviews' }, { status: 500 });
  }
}