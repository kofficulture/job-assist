import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { parseCompanyHints } from '@/lib/company-hints';
import { accountErrorResponse, clientIp } from '@/lib/http';
import { fetchCompanyLayoffs } from '@/lib/layoffs';
import { chargeFreshLookup } from '@/lib/quota';

export const dynamic = 'force-dynamic';

const MAX_NAME_LENGTH = 120;

/**
 * GET /api/company/layoffs?name=[companyName]
 *
 * Classifies layoff risk for a company as NONE_REPORTED, RECENT_HEADLINES or
 * CONFIRMED by combining the bundled Layoffs.fyi dataset with live Google News.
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
    await chargeFreshLookup(user.id, companyName, clientIp(req));
    const hints = parseCompanyHints(req.nextUrl.searchParams);
    const result = await fetchCompanyLayoffs(companyName, undefined, hints);
    return NextResponse.json(result);
  } catch (error: unknown) {
    const handled = accountErrorResponse(error);
    if (handled) return handled;
    console.error('[Layoffs API] Error:', error);
    return NextResponse.json({ error: 'Internal server error while fetching layoff data' }, { status: 500 });
  }
}
