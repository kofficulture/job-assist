import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { BillingConfigError, BillingRequestError, cancelSubscription } from '@/lib/billing';
import { accountErrorResponse } from '@/lib/http';

export const dynamic = 'force-dynamic';

/**
 * POST /api/billing/cancel
 * Cancels the current Monthly subscription at the end of the paid period.
 * Pro stays active until periodEnd. The one-time pass cannot be cancelled.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser(req.headers.get('authorization'));
    const entitlement = await cancelSubscription(user.id);
    return NextResponse.json({
      plan: 'pro',
      product: entitlement.product,
      periodEnd: entitlement.periodEnd,
      cancelAtPeriodEnd: true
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
    console.error('[Billing cancel] Error:', error);
    return NextResponse.json({ error: 'Could not cancel the subscription' }, { status: 500 });
  }
}
