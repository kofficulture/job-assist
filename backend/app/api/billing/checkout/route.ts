import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { BillingConfigError, BillingRequestError, startCheckout } from '@/lib/billing';
import { logAccountEvent } from '@/lib/events';
import { accountErrorResponse } from '@/lib/http';

export const dynamic = 'force-dynamic';

/**
 * POST /api/billing/checkout
 * Body: { "country": "IN", "product": "monthly" | "pass" }
 * India opens Razorpay. Every other country opens Paddle.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Expected a JSON body' }, { status: 400 });
  }

  const country = (body as { country?: unknown })?.country;
  const product = (body as { product?: unknown })?.product;
  if (typeof country !== 'string' || !/^[A-Za-z]{2}$/.test(country)) {
    return NextResponse.json({ error: 'Body must include a two-letter country code' }, { status: 400 });
  }
  if (product !== 'monthly' && product !== 'pass') {
    return NextResponse.json({ error: 'Product must be "monthly" or "pass"' }, { status: 400 });
  }

  try {
    const user = await requireUser(req.headers.get('authorization'));
    const checkout = await startCheckout(user.id, country, product);
    await logAccountEvent({
      userId: user.id,
      eventType: 'checkout_started',
      eventId: `checkout:${checkout.provider}:${checkout.subscriptionId || checkout.orderId || `${user.id}:${Date.now()}`}`,
      provider: checkout.provider,
      product,
      subscriptionId: checkout.subscriptionId ?? checkout.orderId ?? null,
      properties: {
        country: country.toUpperCase(),
        orderId: checkout.orderId ?? null,
        amount: checkout.amount ?? null,
        currency: checkout.currency ?? null
      }
    });
    return NextResponse.json(checkout);
  } catch (error: unknown) {
    const handled = accountErrorResponse(error);
    if (handled) return handled;
    if (error instanceof BillingConfigError) {
      return NextResponse.json({ error: error.message, code: 'billing_unconfigured' }, { status: 503 });
    }
    if (error instanceof BillingRequestError) {
      return NextResponse.json({ error: error.message }, { status: 502 });
    }
    console.error('[Billing checkout] Error:', error);
    return NextResponse.json({ error: 'Could not start checkout' }, { status: 500 });
  }
}
