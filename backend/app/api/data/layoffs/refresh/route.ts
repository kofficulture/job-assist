import { NextRequest, NextResponse } from 'next/server';
import { DEFAULT_LAYOFFS_CSV, rebuildLayoffsDataset } from '@/lib/layoffs-dataset';

export const dynamic = 'force-dynamic';

/**
 * POST /api/data/layoffs/refresh
 * Optional JSON body: { "source": "https://...csv" | "./local.csv" }
 */
export async function POST(req: NextRequest) {
  let source = DEFAULT_LAYOFFS_CSV;
  try {
    const body = (await req.json().catch(() => null)) as { source?: unknown } | null;
    if (typeof body?.source === 'string' && body.source.trim()) {
      source = body.source.trim();
    }
  } catch {
    /* use default */
  }

  try {
    const dataset = await rebuildLayoffsDataset(source);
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