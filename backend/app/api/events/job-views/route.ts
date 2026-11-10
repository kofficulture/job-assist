import { NextRequest, NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth';
import { logJobViews, type JobViewInput } from '@/lib/events';
import { accountErrorResponse } from '@/lib/http';

export const dynamic = 'force-dynamic';

const MAX_BATCH = 25;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PORTAL_RE = /^[a-z][a-z0-9_]{0,31}$/;
const VIEW_KINDS = new Set(['impression', 'detail', 'apply_click']);
const SURFACES = new Set(['feed', 'side_panel', 'job_page']);
const MAX_TEXT = 300;
const MAX_SESSION = 100;
const MAX_DWELL_MS = 24 * 60 * 60 * 1000;
/** Events older than this are dropped; a clock-skewed future event is clamped. */
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_SKEW_MS = 5 * 60 * 1000;

function text(value: unknown, max = MAX_TEXT): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean ? clean.slice(0, max) : null;
}

function occurredAt(value: unknown): string | null {
  const ms =
    typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(ms)) return null;
  const now = Date.now();
  if (ms < now - MAX_AGE_MS) return null;
  return new Date(Math.min(ms, now + MAX_SKEW_MS)).toISOString();
}

function clampRatio(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value));
}

function parseView(raw: unknown): JobViewInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;

  const clientEventId = text(record.clientEventId, 36);
  const portal = text(record.portal, 32);
  const viewKind = text(record.viewKind, 32) || 'detail';
  const surface = text(record.surface, 32) || 'side_panel';
  const occurred = occurredAt(record.occurredAt);

  if (!clientEventId || !UUID_RE.test(clientEventId)) return null;
  if (!portal || !PORTAL_RE.test(portal)) return null;
  if (!VIEW_KINDS.has(viewKind) || !SURFACES.has(surface)) return null;
  if (!occurred) return null;

  const dwell =
    typeof record.dwellMs === 'number' && Number.isFinite(record.dwellMs)
      ? Math.min(MAX_DWELL_MS, Math.max(0, Math.round(record.dwellMs)))
      : null;

  const metadata =
    record.metadata && typeof record.metadata === 'object' && !Array.isArray(record.metadata)
      ? (record.metadata as Record<string, unknown>)
      : undefined;

  return {
    clientEventId,
    portal,
    portalJobId: text(record.portalJobId),
    company: text(record.company),
    jobTitle: text(record.jobTitle),
    location: text(record.location),
    viewKind,
    surface,
    sessionId: text(record.sessionId, MAX_SESSION),
    dwellMs: dwell,
    visibleRatio: clampRatio(record.visibleRatio),
    occurredAt: occurred,
    metadata
  };
}

/**
 * POST /api/events/job-views
 * Body: { "views": [ { clientEventId, portal, portalJobId, ... } ] }
 *
 * Records job listing views for any portal. The extension sends batches from the
 * side panel and feed. Duplicate `clientEventId` values are ignored, so an
 * offline retry cannot double-count. Logging is best-effort and never fails the
 * caller's UI.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Expected a JSON body' }, { status: 400 });
  }

  try {
    const user = await requireUser(req.headers.get('authorization'));
    const rawViews = (body as { views?: unknown })?.views;
    if (!Array.isArray(rawViews)) {
      return NextResponse.json({ error: 'Body must include a "views" array' }, { status: 400 });
    }

    const views = rawViews
      .slice(0, MAX_BATCH)
      .map(parseView)
      .filter((view): view is JobViewInput => view !== null);

    const stored = await logJobViews(user.id, views);
    return NextResponse.json({ stored });
  } catch (error: unknown) {
    const handled = accountErrorResponse(error);
    if (handled) return handled;
    console.error('[Job views API] Error:', error);
    return NextResponse.json({ error: 'Could not record job views' }, { status: 500 });
  }
}
