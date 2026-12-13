import { NextRequest } from 'next/server';

export function clientIp(req: NextRequest): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0]?.trim() || 'local';
  return req.headers.get('x-real-ip') ?? 'local';
}