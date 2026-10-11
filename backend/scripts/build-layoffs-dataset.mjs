#!/usr/bin/env node
/**
 * Build backend/data/layoffs.json from a Layoffs.fyi CSV snapshot.
 *
 * Data © Layoffs.fyi (https://layoffs.fyi) — free to use with attribution.
 * The default source is a community-maintained CSV mirror of the public
 * Layoffs.fyi Airtable, refreshed daily by GitHub Actions.
 *
 * Usage:
 *   node scripts/build-layoffs-dataset.mjs                 # fetch default mirror
 *   node scripts/build-layoffs-dataset.mjs ./layoffs.csv   # from local CSV
 *   node scripts/build-layoffs-dataset.mjs https://...csv  # from another URL
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_SOURCE =
  'https://raw.githubusercontent.com/frankwang0909/tech-layoff-tracker/main/data/raw/layoffs_raw.csv';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_PATH = resolve(__dirname, '../data/layoffs.json');

// ---------------------------------------------------------------------------
// Minimal RFC-4180 CSV parser (handles quoted fields with commas / newlines)
// ---------------------------------------------------------------------------
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    if (row.some((v) => v !== '')) rows.push(row);
  }
  return rows;
}

function toNumber(v) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (!s || s.toUpperCase() === 'NULL') return null;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function toIsoDate(v) {
  if (!v) return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  // M/D/YYYY (older Layoffs.fyi exports)
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function pick(obj, ...keys) {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== '') return obj[k];
  }
  return undefined;
}

async function loadSource(src) {
  if (/^https?:\/\//i.test(src)) {
    const res = await fetch(src);
    if (!res.ok) throw new Error(`Failed to fetch ${src}: HTTP ${res.status}`);
    return res.text();
  }
  return readFile(resolve(process.cwd(), src), 'utf8');
}

async function main() {
  const source = process.argv[2] || DEFAULT_SOURCE;
  console.log(`Reading Layoffs.fyi snapshot from ${source}`);

  const text = (await loadSource(source)).replace(/^\uFEFF/, ''); // strip BOM
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('CSV appears to be empty');

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const records = [];

  for (const cells of rows.slice(1)) {
    const obj = Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? '').trim()]));
    const company = pick(obj, 'company');
    const date = toIsoDate(pick(obj, 'date', 'date_layoffs'));
    if (!company || !date) continue;

    const pctRaw = toNumber(pick(obj, 'percentage_laid_off', 'percentage'));
    records.push({
      company,
      date,
      laidOff: toNumber(pick(obj, 'num_laid_off', 'total_laid_off', 'laid_off')),
      // Normalise percentage to 0..100
      percentage: pctRaw === null ? null : pctRaw <= 1 ? Math.round(pctRaw * 1000) / 10 : pctRaw,
      industry: pick(obj, 'industry') ?? null,
      location: pick(obj, 'location_hq', 'location') ?? null,
      country: pick(obj, 'country') ?? null,
      stage: pick(obj, 'stage') ?? null,
      source: pick(obj, 'source') ?? null
    });
  }

  records.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

  const dates = records.map((r) => r.date);
  const dataset = {
    attribution: 'Data from Layoffs.fyi (https://layoffs.fyi). Free to use with attribution to layoffs.fyi.',
    source,
    generatedAt: new Date().toISOString(),
    dateRange: { start: dates[dates.length - 1] ?? null, end: dates[0] ?? null },
    count: records.length,
    records
  };

  await mkdir(dirname(OUT_PATH), { recursive: true });
  await writeFile(OUT_PATH, JSON.stringify(dataset, null, 1) + '\n', 'utf8');
  console.log(`Wrote ${records.length} records (${dataset.dateRange.start} → ${dataset.dateRange.end}) to ${OUT_PATH}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
