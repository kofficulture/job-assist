import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { accountErrorResponse } from '@/lib/http';
import { dailyUsage, FREE_DAILY_LIMIT, isPro, readEntitlement } from '@/lib/quota';

export const dynamic = 'force-dynamic';

/**
 * GET /api/account
 * The signed-in user's plan and how many distinct companies they have used today.
 */
export async function GET(req: NextRequest) {
  try {
    const user = await requireUser(req.headers.get('authorization'));
    const entitlement = await readEntitlement(user.id);
    const pro = isPro(entitlement);
    const used = pro ? 0 : await dailyUsage(user.id);
    return NextResponse.json({
      email: user.email,
      plan: pro ? 'pro' : 'free',
      product: pro ? entitlement?.product ?? null : null,
      periodEnd: pro ? entitlement?.periodEnd ?? null : null,
      cancelAtPeriodEnd: pro ? Boolean(entitlement?.cancelAtPeriodEnd) : false,
      quota: {
        used,
        limit: pro ? null : FREE_DAILY_LIMIT
      }
    });
  } catch (error: unknown) {
    const handled = accountErrorResponse(error);
    if (handled) return handled;
    console.error('[Account API] Error:', error);
    return NextResponse.json({ error: 'Could not load the account' }, { status: 500 });
  }
}
