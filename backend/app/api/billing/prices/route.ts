import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * GET /api/billing/prices?country=IN
 * Display prices for the account and billing pages. Amounts are in minor units.
 * India reads the live Razorpay plan; everywhere else uses the Paddle prices.
 */

const USD = { currency: 'USD', monthly: 699, pass: 1499 };

const CACHE_MS = 10 * 60 * 1000;

let indiaMonthly: { at: number; amount: number | null } | null = null;

async function readRazorpayMonthly(): Promise<number | null> {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  const planId = process.env.RAZORPAY_MONTHLY_PLAN_ID;
  if (!keyId || !keySecret || !planId) return null;

  try {
    const response = await fetch(`https://api.razorpay.com/v1/plans/${encodeURIComponent(planId)}`, {
      headers: {
        Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString('base64')}`
      },
      cache: 'no-store'
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { item?: { amount?: unknown; currency?: unknown } };
    const amount = body.item?.amount;
    const currency = body.item?.currency;
    return currency === 'INR' && typeof amount === 'number' ? amount : null;
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  const country = (req.nextUrl.searchParams.get('country') || 'US').toUpperCase();
  if (country !== 'IN') {
    return NextResponse.json({ country, ...USD });
  }

  const now = Date.now();
  if (!indiaMonthly || indiaMonthly.amount === null || now - indiaMonthly.at > CACHE_MS) {
    indiaMonthly = { at: now, amount: await readRazorpayMonthly() };
  }

  const passAmount = Number(process.env.RAZORPAY_PASS_AMOUNT_PAISE);
  return NextResponse.json({
    country,
    currency: 'INR',
    monthly: indiaMonthly.amount,
    pass: Number.isFinite(passAmount) && passAmount > 0 ? passAmount : null
  });
}
