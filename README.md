# Job Assist

**Job Assist — Reviews & Layoffs Info** is a **local-first**, open-source Chrome extension plus API for researching employers while you browse jobs. On LinkedIn Jobs it detects the company on screen (or via **Detect job**), then shows **Glassdoor** and **AmbitionBox** ratings, **layoff** signals, and source links—all from a backend you run on your own machine.

There is **no sign-in**, **no hosted service**, and **no usage billing**. You bring your own [Serper](https://serper.dev) API key for review lookups. Company search uses public Wikidata. Layoffs use a bundled [Layoffs.fyi](https://layoffs.fyi/) snapshot you can refresh locally.

Source: [github.com/kofficulture/job-assist](https://github.com/kofficulture/job-assist) · current extension version **1.5.1**

![Job Assist side panel showing Flipkart ratings, layoff headlines, and recently viewed companies](./docs/side-panel.png)

The screenshot is the side panel layout preview. Ratings and headlines in that view are sample data.

## License

Open source under [**Polyform Noncommercial License 1.0.0**](./LICENSE): use and modify for **non-commercial** purposes only. Commercial use requires separate permission. See [LICENSE](./LICENSE).

You are responsible for complying with third-party terms (Serper, Google, Glassdoor, AmbitionBox, LinkedIn, Layoffs.fyi).

## Requirements

- **Git**
- **Node.js** 18+ (20+ recommended)
- **Google Chrome** (Manifest V3)
- **Serper.dev** API key

## Quick start

Clone the repo, then start the local API and load the unpacked extension.

```bash
git clone https://github.com/kofficulture/job-assist.git
cd job-assist
```

### 1. Backend

```bash
cd backend
cp .env.example .env.local   # set SERPER_API_KEY
npm install
npm run dev                  # http://127.0.0.1:3000
```

The first start creates a local API token and prints it in the terminal:

```text
[Job Assist] API token (paste into extension Settings):
<long hex token>
```

Copy that whole hex line. Do not commit it. To print it again later, from `backend/` run `npm run token`, or open `backend/data/api-token`.

Open [http://127.0.0.1:3000](http://127.0.0.1:3000) to confirm the local API is running. API routes reject requests that do not send `Authorization: Bearer <token>`.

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

`extension/dist/` is generated locally and is not committed. Build it after clone:

```bash
cd extension
npm install
npm run build                # src/ → dist/content.js
```

In Chrome:

1. `chrome://extensions` → **Developer mode** → **Load unpacked** → this repo’s **`extension/`** folder
2. List name should be **Job Assist — Reviews & Layoffs Info**
3. Click the extension icon to open the side panel → **Settings** (gear in the header)
4. Leave **Backend URL** as `http://127.0.0.1:3000`
5. Paste the token you copied into **API token**
6. Click **Test connection**. It should say **Connected** and show how many layoff records are loaded

The token is saved in this browser profile. If **Test connection** says **Unauthorized**, copy the token again from the terminal and paste it with no extra spaces.

Reload the extension after every `npm run build` (or use `npm run build:watch` while developing).

### 3. LinkedIn

1. Open [LinkedIn Jobs](https://www.linkedin.com/jobs/) and select a listing (`/jobs` in the URL)
2. Open the side panel from the extension icon
3. If the company does not load, click **Detect job**

Manual company search in the panel uses Wikidata only (no Serper) until you pick a company. Successful lookups are stored as **Recently viewed** in `chrome.storage.local` on this browser profile only.

Optional job-list badges can show rating pills on LinkedIn cards. See [extension/README.md](./extension/README.md).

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
| `docs/side-panel.png` | README screenshot of the side panel |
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

To preview the side panel without loading the extension, serve `extension/` and open `sidepanel.html` in a normal tab. That page uses mock data and does not call Chrome APIs.

## Project structure

```text
job-assist/
├── LICENSE
├── README.md
├── DATA_SOURCES.md
├── docs/
│   └── side-panel.png        # README screenshot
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
    ├── dist/content.js       # generated by npm run build
    └── src/job-sites/
```

## Contributing

Contributions welcome under the non-commercial license. Do not commit `.env.local` or API keys.
