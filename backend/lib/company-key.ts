/**
 * Shared company identity rules for logging and snapshots.
 *
 * The same key must be used by quota, snapshots, search events, and job views so
 * "Nielsen", "nielsen", and " Nielsen " all point at one company.
 */

import { normalizeCountryCode } from './company-hints';

export function companyKey(name: string): string {
  return name.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Country bucket for snapshots. India and an unknown country share the empty
 * bucket because the Redis cache key already does that (`diligence:v2:*`), so
 * both layers agree on which result belongs to which entry.
 */
export function snapshotCountry(code?: string | null): string {
  const normalized = normalizeCountryCode(code);
  return normalized && normalized !== 'IN' ? normalized : '';
}
