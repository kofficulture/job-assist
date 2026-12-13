/**
 * Runtime load of data/layoffs.json with optional rebuild from CSV.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { LayoffRecord } from './layoffs';

export const DEFAULT_LAYOFFS_CSV =
  'https://raw.githubusercontent.com/frankwang0909/tech-layoff-tracker/main/data/raw/layoffs_raw.csv';

export interface LayoffDatasetFile {
  attribution: string;
  source: string;
  generatedAt: string;
  dateRange: { start: string | null; end: string | null };
  count: number;
  records: LayoffRecord[];
}

function dataPath(): string {
  return process.env.LAYOFFS_DATA_PATH?.trim() || resolve(process.cwd(), 'data', 'layoffs.json');
}

let loaded: LayoffDatasetFile | null = null;

export function invalidateLayoffsDataset(): void {
  loaded = null;
}

export async function readLayoffsDatasetFromDisk(): Promise<LayoffDatasetFile> {
  const text = await readFile(dataPath(), 'utf8');
  return JSON.parse(text) as LayoffDatasetFile;
}

export async function getLayoffsDataset(): Promise<LayoffDatasetFile> {
  if (loaded) return loaded;
  loaded = await readLayoffsDatasetFromDisk();
  return loaded;
}

export async function getLayoffsDatasetMeta(): Promise<{
  attribution: string;
  source: string;
  generatedAt: string;
  dateRange: { start: string | null; end: string | null };
  count: number;
}> {
  const dataset = await getLayoffsDataset();
  return {
    attribution: dataset.attribution,
    source: dataset.source,
    generatedAt: dataset.generatedAt,
    dateRange: dataset.dateRange,
    count: dataset.count
  };
}

// ---------------------------------------------------------------------------
// CSV build (shared with scripts/build-layoffs-dataset.mjs)
// ---------------------------------------------------------------------------

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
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

function toNumber(v: unknown): number | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (!s || s.toUpperCase() === 'NULL') return null;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

function toIsoDate(v: unknown): string | null {
  if (!v) return null;
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function pick(obj: Record<string, string>, ...keys: string[]): string | undefined {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== '') return obj[k];
  }
  return undefined;
}

async function loadCsvSource(src: string): Promise<string> {
  if (src !== DEFAULT_LAYOFFS_CSV) {
    throw new Error('Layoffs refresh only accepts the pinned Layoffs.fyi CSV URL');
  }
  const res = await fetch(src, { redirect: 'error' });
  if (!res.ok) throw new Error(`Failed to fetch layoffs CSV: HTTP ${res.status}`);
  return res.text();
}

export async function rebuildLayoffsDataset(source: string = DEFAULT_LAYOFFS_CSV): Promise<LayoffDatasetFile> {
  const text = (await loadCsvSource(source)).replace(/^\uFEFF/, '');
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('CSV appears to be empty');

  const header = rows[0].map((h) => h.trim().toLowerCase());
  const records: LayoffRecord[] = [];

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
  const dataset: LayoffDatasetFile = {
    attribution: 'Data from Layoffs.fyi (https://layoffs.fyi). Free to use with attribution to layoffs.fyi.',
    source,
    generatedAt: new Date().toISOString(),
    dateRange: { start: dates[dates.length - 1] ?? null, end: dates[0] ?? null },
    count: records.length,
    records
  };

  const out = dataPath();
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(dataset, null, 1) + '\n', 'utf8');
  loaded = dataset;
  return dataset;
}