import { NextRequest, NextResponse } from 'next/server';
import { applyRazorpayEvent, verifyRazorpaySignature } from '@/lib/billing';

export const dynamic = 'force-dynamic';

/**
 * POST /api/billing/razorpay
 * Razorpay webhook. The signature is checked before any plan change.
 */
export async function POST(req: NextRequest) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET || '';
  if (!secret) {
    return NextResponse.json({ error: 'Razorpay webhooks are not configured.' }, { status: 503 });
  }

  const raw = await req.text();
  if (!verifyRazorpaySignature(raw, req.headers.get('x-razorpay-signature'), secret)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
  }

  let event: unknown;
  try {
    event = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: 'Expected a JSON body' }, { status: 400 });
  }

  try {
    await applyRazorpayEvent(event, Date.now(), req.headers.get('x-razorpay-event-id'));
    return NextResponse.json({ received: true });
  } catch (error) {
    console.error('[Razorpay webhook] Error:', error);
    return NextResponse.json({ error: 'Could not record the payment' }, { status: 500 });
  }
}
