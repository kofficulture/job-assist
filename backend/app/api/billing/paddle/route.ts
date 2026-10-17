import { NextRequest, NextResponse } from 'next/server';
import { applyPaddleEvent, verifyPaddleSignature } from '@/lib/billing';

export const dynamic = 'force-dynamic';

/**
 * POST /api/billing/paddle
 * Paddle Billing notification. The signature is checked before any plan change.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.PADDLE_WEBHOOK_SECRET || '';
  if (!secret) {
    return NextResponse.json({ error: 'Paddle webhooks are not configured.' }, { status: 503 });
  }

  const raw = await req.text();
  if (!verifyPaddleSignature(raw, req.headers.get('paddle-signature'), secret)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
  }

  let event: unknown;
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Expected a JSON body' }, { status: 400 });
  }

  try {
    await applyPaddleEvent(event);
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error('[Paddle webhook] Error:', error);
    return NextResponse.json({ error: 'Could not record the payment' }, { status: 500 });
  }
}
