import { NextResponse } from 'next/server';
import { getLayoffsDatasetMeta } from '@/lib/layoffs-dataset';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const meta = await getLayoffsDatasetMeta();
    return NextResponse.json(meta);
  } catch (error) {
    console.error('[Layoffs meta] Error:', error);
    return NextResponse.json({ error: 'Layoffs dataset is not available.' }, { status: 500 });
  }
}