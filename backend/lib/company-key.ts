/** Normalized company id for cache keys and matching (case/spacing insensitive). */

import { normalizeCountryCode } from './company-hints';

export function companyKey(name: string): string {
  return name.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Country bucket for cache metadata (India and unknown share the empty bucket). */
export function snapshotCountry(code?: string | null): string {
  const normalized = normalizeCountryCode(code);
  return normalized && normalized !== 'IN' ? normalized : '';
}
