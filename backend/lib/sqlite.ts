/**
 * File-based diligence cache (local single-user mode).
 */

import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { DiligencePayload } from './diligence';

const DEFAULT_DB = resolve(process.cwd(), 'data', 'cache.db');

let db: Database.Database | null = null;

function databasePath(): string {
  return process.env.SQLITE_PATH?.trim() || DEFAULT_DB;
}

function getDb(): Database.Database {
  if (db) return db;
  const path = databasePath();
  mkdirSync(dirname(path), { recursive: true });
  db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS diligence_cache (
      cache_key    TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      fetched_at   INTEGER NOT NULL,
      expires_at   INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_diligence_expires ON diligence_cache(expires_at);
  `);
  return db;
}

export interface CachedDiligenceEnvelope extends DiligencePayload {
  company: string;
}

export function getDiligenceCache(key: string): CachedDiligenceEnvelope | null {
  const now = Date.now();
  const row = getDb()
    .prepare(
      `SELECT payload_json FROM diligence_cache WHERE cache_key = ? AND expires_at > ?`
    )
    .get(key, now) as { payload_json: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.payload_json) as CachedDiligenceEnvelope;
  } catch {
    return null;
  }
}

export function getDiligenceCacheMany(keys: string[]): (CachedDiligenceEnvelope | null)[] {
  if (!keys.length) return [];
  const now = Date.now();
  const placeholders = keys.map(() => '?').join(',');
  const rows = getDb()
    .prepare(
      `SELECT cache_key, payload_json FROM diligence_cache
       WHERE cache_key IN (${placeholders}) AND expires_at > ?`
    )
    .all(...keys, now) as { cache_key: string; payload_json: string }[];

  const byKey = new Map<string, CachedDiligenceEnvelope>();
  for (const row of rows) {
    try {
      byKey.set(row.cache_key, JSON.parse(row.payload_json) as CachedDiligenceEnvelope);
    } catch {
      /* skip corrupt row */
    }
  }
  return keys.map((key) => byKey.get(key) ?? null);
}

export function setDiligenceCache(key: string, payload: CachedDiligenceEnvelope, ttlSeconds: number): void {
  const fetchedAt = payload.timestamp || Date.now();
  const expiresAt = fetchedAt + ttlSeconds * 1000;
  getDb()
    .prepare(
      `INSERT INTO diligence_cache (cache_key, payload_json, fetched_at, expires_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         fetched_at = excluded.fetched_at,
         expires_at = excluded.expires_at`
    )
    .run(key, JSON.stringify(payload), fetchedAt, expiresAt);
}

export function pruneDiligenceCache(): number {
  const result = getDb().prepare(`DELETE FROM diligence_cache WHERE expires_at <= ?`).run(Date.now());
  return result.changes;
}