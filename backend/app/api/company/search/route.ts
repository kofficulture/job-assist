import { NextRequest, NextResponse } from 'next/server';
import { CompanySearchError, searchCompanies } from '@/lib/company-search';
import { requireApiToken } from '@/lib/http';

export const dynamic = 'force-dynamic';

const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 80;

/**
 * GET /api/company/search?q=flip
 *
 * Free typeahead over Wikidata (no Serper, no quota).
 */
export async function GET(req: NextRequest) {
  const denied = requireApiToken(req);
  if (denied) return denied;

  const rawQuery = req.nextUrl.searchParams.get('q') ?? '';
  const query = rawQuery.replace(/\s+/g, ' ').trim();

  if (query.length < MIN_QUERY_LENGTH) {
    return NextResponse.json(
      { error: `Query parameter "q" must be at least ${MIN_QUERY_LENGTH} characters` },
      { status: 400 }
    );
  }
  if (query.length > MAX_QUERY_LENGTH) {
    return NextResponse.json(
      { error: `Query parameter "q" must be at most ${MAX_QUERY_LENGTH} characters` },
      { status: 400 }
    );
  }

  try {
    const results = await searchCompanies(query);
    return NextResponse.json(
      { query, results },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: unknown) {
    if (error instanceof CompanySearchError) {
      console.error('[Company Search API] Wikidata error:', error.message);
      return NextResponse.json(
        { error: 'Company search is unavailable right now. Try again or search the web.', code: 'search_unavailable' },
        { status: 502 }
      );
    }

    console.error('[Company Search API] Error:', error);
    return NextResponse.json({ error: 'Internal server error while searching companies' }, { status: 500 });
  }
}