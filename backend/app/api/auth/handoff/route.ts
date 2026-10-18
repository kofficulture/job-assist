import { NextRequest, NextResponse } from 'next/server';
import { redisCommand } from '@/lib/redis';

export const dynamic = 'force-dynamic';

const HANDOFF_TTL_SECONDS = 120;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function handoffKey(code: string): string {
  return `handoff:v1:${code}`;
}

/**
 * POST /api/auth/handoff
 * The sign-in tab leaves the Google session here for the extension to collect.
 * The code is a one-time value the extension created before opening the tab.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as {
    code?: unknown;
    accessToken?: unknown;
    refreshToken?: unknown;
    expiresAt?: unknown;
  } | null;
  const code = typeof body?.code === 'string' ? body.code : '';
  const accessToken = typeof body?.accessToken === 'string' ? body.accessToken : '';
  const refreshToken = typeof body?.refreshToken === 'string' ? body.refreshToken : '';
  const expiresAt = Number(body?.expiresAt);
  if (!UUID.test(code) || accessToken.length < 20 || accessToken.length > 8000 || refreshToken.length < 20 || refreshToken.length > 8000 || !Number.isFinite(expiresAt)) {
    return NextResponse.json({ error: 'Invalid handoff.' }, { status: 400 });
  }

  try {
    await redisCommand([
      'SET',
      handoffKey(code),
      JSON.stringify({ accessToken, refreshToken, expiresAt }),
      'EX',
      HANDOFF_TTL_SECONDS
    ]);
  } catch {
    return NextResponse.json({ error: 'Could not store the sign-in handoff.' }, { status: 503 });
  }
  return NextResponse.json({ ok: true });
}

/**
 * GET /api/auth/handoff?code=
 * Returns the session once, then deletes it. 204 means the tab has not finished yet.
 */
export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get('code') || '';
  if (!UUID.test(code)) {
    return NextResponse.json({ error: 'Invalid handoff.' }, { status: 400 });
  }

  try {
    const raw = await redisCommand(['GETDEL', handoffKey(code)]);
    if (typeof raw !== 'string' || !raw) return new NextResponse(null, { status: 204 });
    const parsed = JSON.parse(raw) as { accessToken?: string; refreshToken?: string; expiresAt?: number };
    if (!parsed.accessToken || !parsed.refreshToken || !Number.isFinite(Number(parsed.expiresAt))) {
      return new NextResponse(null, { status: 204 });
    }
    return NextResponse.json({
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      expiresAt: Number(parsed.expiresAt)
    });
  } catch {
    return NextResponse.json({ error: 'Could not read the sign-in handoff.' }, { status: 503 });
  }
}
