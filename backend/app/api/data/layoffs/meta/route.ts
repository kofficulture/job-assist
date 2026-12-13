import { NextRequest, NextResponse } from 'next/server';
import { requireApiToken } from '@/lib/http';
import { getLayoffsDatasetMeta } from '@/lib/layoffs-dataset';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const denied = requireApiToken(req);
  if (denied) return denied;

  try {
    const meta = await getLayoffsDatasetMeta();
    return NextResponse.json(meta);
  } catch (error) {
    console.error('[Layoffs meta] Error:', error);
    return NextResponse.json({ error: 'Layoffs dataset is not available.' }, { status: 500 });
  }
}