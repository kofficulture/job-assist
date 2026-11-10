/**
 * Minimal Supabase PostgREST client for the service role.
 *
 * Every call runs as service_role, which bypasses Row Level Security, so this
 * module is server-only: the key must never be prefixed NEXT_PUBLIC_ and must
 * never reach the extension.
 *
 * Postgres is the system of record. Redis is only a cache in front of it.
 */

const DB_TIMEOUT_MS = 5_000;

export class DbError extends Error {
  readonly code: string | null;
  readonly status: number;

  constructor(message: string, status = 0, code: string | null = null) {
    super(message);
    this.name = 'DbError';
    this.status = status;
    this.code = code;
  }
}

function dbConfig(): { url: string; key: string } | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, '');
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  return { url, key };
}

export function isDbConfigured(): boolean {
  return dbConfig() !== null;
}

interface PostgrestErrorBody {
  message?: string;
  code?: string;
  details?: string;
  hint?: string;
}

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const cfg = dbConfig();
  if (!cfg) throw new DbError('Supabase is not configured');

  let response: Response;
  try {
    response = await fetch(`${cfg.url}/rest/v1${path}`, {
      ...init,
      headers: {
        apikey: cfg.key,
        Authorization: `Bearer ${cfg.key}`,
        'Content-Type': 'application/json',
        ...(init.headers || {})
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(DB_TIMEOUT_MS)
    });
  } catch (error) {
    throw new DbError(error instanceof Error ? error.message : 'Supabase request failed');
  }

  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }

  if (!response.ok) {
    const detail = (body && typeof body === 'object' ? body : {}) as PostgrestErrorBody;
    throw new DbError(
      detail.message || `Supabase HTTP ${response.status}`,
      response.status,
      detail.code || null
    );
  }

  return body as T;
}

/** `GET /rest/v1/<table>?<query>`. `query` is a raw PostgREST filter string. */
export function dbSelect<T>(table: string, query: string): Promise<T[]> {
  const suffix = query ? `?${query}` : '';
  return request<T[]>(`/${table}${suffix}`, { method: 'GET' });
}

/**
 * `POST /rest/v1/rpc/<fn>`. A function that returns a table comes back as an
 * array; a composite return comes back as an object. Callers normalise.
 */
export function dbRpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  return request<T>(`/rpc/${fn}`, {
    method: 'POST',
    body: JSON.stringify(args)
  });
}

export interface InsertOptions {
  /** Column list for an upsert, e.g. `company_key` or `a,b`. */
  onConflict?: string;
  /** Keep the existing row instead of updating it on conflict. */
  ignoreDuplicates?: boolean;
  /** Return the written rows. Defaults to true. */
  returnRows?: boolean;
}

/** `POST /rest/v1/<table>`, with optional upsert behaviour. */
export function dbInsert<T>(
  table: string,
  rows: Record<string, unknown> | Record<string, unknown>[],
  options: InsertOptions = {}
): Promise<T[]> {
  const params = new URLSearchParams();
  if (options.onConflict) params.set('on_conflict', options.onConflict);

  const prefer: string[] = [];
  if (options.returnRows !== false) prefer.push('return=representation');
  if (options.onConflict) {
    prefer.push(options.ignoreDuplicates ? 'resolution=ignore-duplicates' : 'resolution=merge-duplicates');
  }

  return request<T[]>(`/${table}${params.size ? `?${params.toString()}` : ''}`, {
    method: 'POST',
    body: JSON.stringify(Array.isArray(rows) ? rows : [rows]),
    headers: prefer.length ? { Prefer: prefer.join(',') } : {}
  });
}

/** `PATCH /rest/v1/<table>?<filter>`. Returns the updated rows. */
export function dbUpdate<T>(
  table: string,
  filter: string,
  values: Record<string, unknown>
): Promise<T[]> {
  return request<T[]>(`/${table}?${filter}`, {
    method: 'PATCH',
    body: JSON.stringify(values),
    headers: { Prefer: 'return=representation' }
  });
}
