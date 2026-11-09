import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { BillingConfigError, reconcileRazorpay } from '@/lib/billing';
import { accountErrorResponse } from '@/lib/http';

export const dynamic = 'force-dynamic';

/**
 * POST /api/billing/reconcile
 * Safety net when a webhook is late or cannot reach the backend. Finds a paid
 * Razorpay subscription/pass for the signed-in user and records the entitlement.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser(req.headers.get('authorization'));
    const entitlement = await reconcileRazorpay(user.id);
    if (!entitlement) return NextResponse.json({ plan: 'free' });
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
      return NextResponse.json({ plan: 'free' });
    }
    console.error('[Billing reconcile] Error:', error);
    return NextResponse.json({ error: 'Could not check the payment status' }, { status: 500 });
  }
}
