/**
 * Minimal Upstash Redis REST client.
 * Commands are POSTed as JSON arrays; no SDK dependency.
 */

const REDIS_TIMEOUT_MS = 4_000;

export class RedisError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RedisError';
  }
}

interface UpstashResponse {
  result?: unknown;
  error?: string;
}

function redisConfig(): { url: string; token: string } | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.replace(/\/$/, '');
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return { url, token };
}

export function isRedisConfigured(): boolean {
  return redisConfig() !== null;
}

async function post(path: string, body: unknown): Promise<Response> {
  const cfg = redisConfig();
  if (!cfg) throw new RedisError('Upstash Redis is not configured');

  return fetch(`${cfg.url}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(REDIS_TIMEOUT_MS)
  });
}

/** Run one Redis command. `['GET', key]` / `['SET', key, value, 'EX', seconds]`. */
export async function redisCommand(command: (string | number)[]): Promise<unknown> {
  const res = await post('', command);
  const data = (await res.json()) as UpstashResponse;
  if (!res.ok || data.error) {
    throw new RedisError(data.error || `Upstash Redis HTTP ${res.status}`);
  }
  return data.result;
}

/** Run several commands in one round trip. Result order matches `commands`. */
export async function redisPipeline(commands: (string | number)[][]): Promise<unknown[]> {
  const res = await post('/pipeline', commands);
  const data = (await res.json()) as UpstashResponse[] | UpstashResponse;
  if (!res.ok || !Array.isArray(data)) {
    const message = !Array.isArray(data) && data.error ? data.error : `Upstash Redis pipeline HTTP ${res.status}`;
    throw new RedisError(message);
  }
  return data.map((entry) => {
    if (entry.error) throw new RedisError(entry.error);
    return entry.result;
  });
}
