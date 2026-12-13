import { NextRequest, NextResponse } from 'next/server';

/**
 * The extension reaches this API through host permissions, which bypass CORS.
 * Browser pages do not. Only the extension and local preview origins may call it.
 */
function isAllowedOrigin(origin: string): boolean {
  if (origin.startsWith('chrome-extension://')) return true;
  try {
    const url = new URL(origin);
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  } catch {
    return false;
  }
}

export function middleware(req: NextRequest) {
  const origin = req.headers.get('origin');
  const allow = origin !== null && isAllowedOrigin(origin);
  const headers = new Headers();

  if (allow && origin) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Vary', 'Origin');
    headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  }

  if (req.method === 'OPTIONS') {
    return new NextResponse(null, { status: allow ? 204 : 403, headers });
  }

  const res = NextResponse.next();
  headers.forEach((value, key) => res.headers.set(key, value));
  return res;
}

export const config = {
  matcher: '/api/:path*'
};
