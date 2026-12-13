# Job Assist

**Job Assist — Reviews & Layoffs Info** is a **local-first**, open-source Chrome extension plus API for researching employers while you browse jobs. On LinkedIn Jobs it detects the company on screen (or via **Detect job**), then shows **Glassdoor** and **AmbitionBox** ratings, **layoff** signals, and source links—all from a backend you run on your own machine.

There is **no sign-in**, **no hosted service**, and **no usage billing**. You bring your own [Serper](https://serper.dev) API key for review lookups. Company search uses public Wikidata. Layoffs use a bundled [Layoffs.fyi](https://layoffs.fyi/) snapshot you can refresh locally.

## License

Open source under [**Polyform Noncommercial License 1.0.0**](./LICENSE): use and modify for **non-commercial** purposes only. Commercial use requires separate permission. See [LICENSE](./LICENSE).

You are responsible for complying with third-party terms (Serper, Google, Glassdoor, AmbitionBox, LinkedIn, Layoffs.fyi).

## Requirements

- **Node.js** 18+ (20+ recommended)
- **Google Chrome** (Manifest V3)
- **Serper.dev** API key

## Quick start

### 1. Backend

```bash
cd backend
cp .env.example .env.local   # set SERPER_API_KEY
npm install
npm run dev                  # http://127.0.0.1:3000
```

Verify Serper (optional):

```bash
cd backend && npm run verify
```

| Variable | Purpose |
|----------|---------|
| `SERPER_API_KEY` | **Required** — ratings via Serper SERP |
| `SQLITE_PATH` | Optional — cache file (default `backend/data/cache.db`) |
| `LAYOFFS_DATA_PATH` | Optional — layoffs JSON (default `backend/data/layoffs.json`) |

### 2. Extension

```bash
cd extension
npm install
npm run build                # src/ → dist/content.js
```

In Chrome:

1. `chrome://extensions` → **Developer mode** → **Load unpacked** → this repo’s **`extension/`** folder
2. List name should be **Job Assist — Reviews & Layoffs Info**
3. Open the side panel → **Settings** (gear in the header) → set **Backend URL** (default `http://127.0.0.1:3000`) → **Test connection**

Reload the extension after every `npm run build` (or use `npm run build:watch` while developing).

### 3. LinkedIn

1. Open [LinkedIn Jobs](https://www.linkedin.com/jobs/) and select a listing (`/jobs` in the URL)
2. Open the side panel from the extension icon
3. If the company does not load, click **Detect job**

Manual company search in the panel uses Wikidata only (no Serper) until you pick a company.

## How it works

```text
LinkedIn tab (content script)  →  background  →  side panel
                                      ↓
                            local Next.js API (SQLite cache)
                                      ↓
              Serper · Wikidata · Layoffs.fyi · Google News RSS
```

| Piece | Role |
|-------|------|
| `extension/` | MV3 extension: detection, side panel, optional job-list badges |
| `backend/` | Next.js API: company lookup, search, badges, layoffs refresh |
| `backend/data/cache.db` | 14-day SQLite cache (created at runtime) |
| `backend/data/layoffs.json` | Bundled layoffs snapshot |
| `designs/Home.pen` | UI reference (pen.dev); see [designs/README.md](./designs/README.md) |

More detail: [DATA_SOURCES.md](./DATA_SOURCES.md), [extension/README.md](./extension/README.md).

## API (local)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/company/diligence?name=…` | Ratings + layoffs (cached 14 days) |
| `GET` | `/api/company/search?q=…` | Wikidata typeahead |
| `GET` | `/api/company/reviews?name=…` | Reviews only |
| `GET` | `/api/company/layoffs?name=…` | Layoffs only |
| `POST` | `/api/company/badges` | Batch ratings for job-list badges |
| `GET` | `/api/data/layoffs/meta` | Layoffs snapshot metadata |
| `POST` | `/api/data/layoffs/refresh` | Download latest Layoffs.fyi CSV |

Layoffs refresh: extension **Settings**, or `cd backend && npm run build:layoffs`.

## Adding job sites

Pluggable detectors live under `extension/src/job-sites/` (LinkedIn included). See **[extension/JOB_SITES.md](./extension/JOB_SITES.md)**.

## Development

```bash
cd extension && npm run build:watch
# Reload chrome://extensions when dist/content.js changes
```

## Project structure

```text
job-assist/
├── LICENSE
├── README.md
├── DATA_SOURCES.md
├── designs/
│   ├── Home.pen              # pen.dev UI mocks
│   └── README.md
├── backend/
│   ├── app/api/company/
│   ├── app/api/data/layoffs/
│   ├── lib/
│   ├── data/
│   └── scripts/
└── extension/
    ├── JOB_SITES.md
    ├── manifest.json
    ├── options.html          # Settings page (API URL, layoffs)
    ├── dist/content.js
    └── src/job-sites/
```

## Contributing

Contributions welcome under the non-commercial license. Do not commit `.env.local` or API keys.