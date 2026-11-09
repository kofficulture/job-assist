import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { BillingConfigError, BillingRequestError, confirmRazorpay } from '@/lib/billing';
import { accountErrorResponse } from '@/lib/http';

export const dynamic = 'force-dynamic';

/**
 * POST /api/billing/confirm
 * Body: { paymentId, signature, orderId? , subscriptionId? }
 * Verifies the Razorpay checkout signature and grants Pro without waiting for a webhook.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Expected a JSON body' }, { status: 400 });
  }

  const record = (body || {}) as Record<string, unknown>;
  const paymentId = typeof record.paymentId === 'string' ? record.paymentId : '';
  const orderId = typeof record.orderId === 'string' ? record.orderId : '';
  const subscriptionId = typeof record.subscriptionId === 'string' ? record.subscriptionId : '';
  const signature = typeof record.signature === 'string' ? record.signature : '';
  if (!paymentId || !signature || (!orderId && !subscriptionId)) {
    return NextResponse.json(
      { error: 'Body must include paymentId, signature, and an orderId or subscriptionId' },
      { status: 400 }
    );
  }

  try {
    const user = await requireUser(req.headers.get('authorization'));
    const entitlement = await confirmRazorpay(user.id, { paymentId, orderId, subscriptionId, signature });
    return NextResponse.json({
      plan: 'pro',
      product: entitlement.product,
      periodEnd: entitlement.periodEnd,
      cancelAtPeriodEnd: Boolean(entitlement.cancelAtPeriodEnd)
    });
  } catch (error: unknown) {
    const handled = accountErrorResponse(error);
    if (handled) return handled;
    if (error instanceof BillingConfigError) {
      return NextResponse.json({ error: error.message, code: 'billing_unconfigured' }, { status: 503 });
    }
    if (error instanceof BillingRequestError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    console.error('[Billing confirm] Error:', error);
    return NextResponse.json({ error: 'Could not confirm the payment' }, { status: 500 });
  }
}
