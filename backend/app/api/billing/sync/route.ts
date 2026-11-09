import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { syncEntitlement } from '@/lib/billing';
import { accountErrorResponse } from '@/lib/http';
import { dailyUsage, FREE_DAILY_LIMIT, isPro, readEntitlement, type Entitlement } from '@/lib/quota';

export const dynamic = 'force-dynamic';

/**
 * POST /api/billing/sync
 * Runs on login and when the side panel/account page opens. Re-checks the
 * provider, restores a still-paid plan, and removes an expired record so the
 * account downgrades to Free.
 */
export async function POST(req: NextRequest) {
  try {
    const user = await requireUser(req.headers.get('authorization'));
    let entitlement: Entitlement | null = null;
    try {
      entitlement = await syncEntitlement(user.id);
    } catch (error) {
      console.error('[Account sync] Entitlement sync failed:', error);
      entitlement = await readEntitlement(user.id).catch(() => null);
    }

    const pro = isPro(entitlement);
    const used = pro ? 0 : await dailyUsage(user.id).catch(() => 0);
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
    console.error('[Account sync] Error:', error);
    return NextResponse.json({ error: 'Could not sync the account' }, { status: 500 });
  }
}
