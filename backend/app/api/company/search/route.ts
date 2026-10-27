import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { CompanySearchError, searchCompanies } from '@/lib/company-search';
import { accountErrorResponse } from '@/lib/http';

export const dynamic = 'force-dynamic';

const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 80;

/**
 * GET /api/company/search?q=flip
 *
 * Free typeahead over Wikidata. It never calls Serper, never reads or writes the
 * diligence cache, and never counts toward the daily lookup quota. The client
 * still has to require a sign-in because the same panel starts paid lookups.
 */
export async function GET(req: NextRequest) {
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
    await requireUser(req.headers.get('authorization'));
    const results = await searchCompanies(query);
    return NextResponse.json(
      { query, results },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: unknown) {
    const handled = accountErrorResponse(error);
    if (handled) return handled;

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
