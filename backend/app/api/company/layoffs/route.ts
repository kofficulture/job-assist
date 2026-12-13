import { NextRequest, NextResponse } from 'next/server';
import { parseCompanyHints } from '@/lib/company-hints';
import { requireApiToken } from '@/lib/http';
import { fetchCompanyLayoffs } from '@/lib/layoffs';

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
    const result = await fetchCompanyLayoffs(companyName, undefined, hints);
    return NextResponse.json(result);
  } catch (error: unknown) {
    console.error('[Layoffs API] Error:', error);
    return NextResponse.json({ error: 'Internal server error while fetching layoff data' }, { status: 500 });
  }
}