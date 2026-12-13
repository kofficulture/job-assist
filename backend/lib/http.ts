import { NextRequest, NextResponse } from 'next/server';
import { ensureApiToken, tokensEqual } from './api-token';

export function requireApiToken(req: NextRequest): NextResponse | null {
  const header = req.headers.get('authorization') ?? '';
  const presented = /^Bearer\s+(\S+)\s*$/i.exec(header)?.[1] ?? '';
  if (!tokensEqual(presented, ensureApiToken())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  return null;
}

export function clientIp(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0]?.trim() || 'local';
  return req.headers.get('x-real-ip') ?? 'local';
}