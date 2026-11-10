import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { companyKey } from '@/lib/company-key';
import { parseCompanyHints } from '@/lib/company-hints';
import { fetchCompanyDiligence } from '@/lib/diligence';
import { ENTRY_POINTS, logSearchEvent, type EntryPoint } from '@/lib/events';
import { accountErrorResponse, clientIp } from '@/lib/http';
import { SerperError } from '@/lib/reviews';

export const dynamic = 'force-dynamic';

const MAX_NAME_LENGTH = 120;
const MAX_QUERY_LENGTH = 200;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function entryPoint(raw: string | null): EntryPoint {
  return ENTRY_POINTS.includes(raw as EntryPoint) ? (raw as EntryPoint) : 'manual_search';
}

/**
 * GET /api/company/diligence?name=[companyName]
 *
 * Reviews + layoff classification in one response, served from a 14-day Redis
 * cache, then from a Postgres snapshot, then fresh. Requires a signed-in user.
 * Every lookup of a distinct company counts toward the 5/day free quota,
 * including cache hits; fresh lookups also count toward the hourly per-IP limit.
 *
 * Optional telemetry params:
 *   entryPoint  manual_search | job_context | recent_company
 *   q           what the user typed (typeahead is never sent here)
 *   jobViewId   job_views.id when the lookup came from a job listing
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

  const startedAt = Date.now();
  const query = (req.nextUrl.searchParams.get('q') || '').replace(/\s+/g, ' ').trim();
  const rawJobViewId = req.nextUrl.searchParams.get('jobViewId') || '';
  const jobViewId = UUID_RE.test(rawJobViewId) ? rawJobViewId : null;
  const source = entryPoint(req.nextUrl.searchParams.get('entryPoint'));

  try {
    const user = await requireUser(req.headers.get('authorization'));
    const hints = parseCompanyHints(req.nextUrl.searchParams);
    const result = await fetchCompanyDiligence(companyName, clientIp(req), user.id, hints);

    // A completed lookup only; a typeahead suggestion never reaches this route.
    await logSearchEvent({
      userId: user.id,
      company: companyName,
      companyKey: companyKey(companyName),
      query: query ? query.slice(0, MAX_QUERY_LENGTH) : null,
      countryCode: hints.countryCode || null,
      entryPoint: source,
      jobViewId,
      snapshotId: result.snapshotId,
      companyId: result.companyId,
      servedFrom: result.servedFrom,
      plan: result.plan,
      quotaUsed: result.quotaUsed,
      latencyMs: Date.now() - startedAt
    });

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
