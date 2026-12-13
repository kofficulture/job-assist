import { NextRequest, NextResponse } from 'next/server';
import { requireApiToken } from '@/lib/http';
import { rebuildLayoffsDataset } from '@/lib/layoffs-dataset';

export const dynamic = 'force-dynamic';

/**
 * POST /api/data/layoffs/refresh
 *
 * Always downloads the pinned Layoffs.fyi CSV. A request body is ignored so
 * callers cannot point this endpoint at another URL or a local file.
 */
export async function POST(req: NextRequest) {
  const denied = requireApiToken(req);
  if (denied) return denied;

  try {
    const dataset = await rebuildLayoffsDataset();
    return NextResponse.json({
      ok: true,
      generatedAt: dataset.generatedAt,
      dateRange: dataset.dateRange,
      count: dataset.count,
      source: dataset.source
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Refresh failed';
    console.error('[Layoffs refresh] Error:', error);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}