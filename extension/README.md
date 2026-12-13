# Job Assist — Chrome extension

Manifest V3 extension listed in Chrome as **Job Assist — Reviews & Layoffs Info**. Side panel for LinkedIn Jobs and manual company search. Uses the **local** API in `../backend` (no cloud account).

## Build

```bash
cd extension
npm install          # once
npm run build        # → dist/content.js
npm run build:watch  # while editing src/
```

Reload on `chrome://extensions` after each build.

## Install

1. `npm run build` so `dist/content.js` exists.
2. `chrome://extensions` → **Developer mode** → **Load unpacked** → this **`extension/`** directory (not an old `job-diligence` copy).
3. Side panel header: **Job Assist**, subtitle with version, **Detect job**, **Settings** (gear).

## Settings

Open **Settings** from the **gear** in the panel header (opens `options.html`):

| Control | Purpose |
|---------|---------|
| **Backend URL** | Where the extension calls the API (default `http://127.0.0.1:3000`) |
| **API token** | Local token printed by `npm run dev` (also `backend/data/api-token`) |
| **Test connection** | Saves URL and token, then calls `GET /api/data/layoffs/meta` |
| **Download latest layoffs data** | `POST /api/data/layoffs/refresh` |

Backend: `SERPER_API_KEY` in `backend/.env.local`, then `cd backend && npm run dev`. Copy the hex token printed under `paste into extension Settings`, paste it into **API token**, and click **Test connection**.

## LinkedIn

1. [LinkedIn Jobs](https://www.linkedin.com/jobs/) with `/jobs` in the URL
2. Select a job in the list
3. Open the side panel
4. **Detect job** if needed (script inject when the tab opened before the extension loaded)

Shows AmbitionBox / Glassdoor scores, layoff status, **Recently viewed** (`chrome.storage.local` only).

## Manual search

Type in the search field for Wikidata suggestions (no Serper). Choosing a company runs a **company lookup** on the backend (uses Serper via your local API when not cached).

## Job-list badges

`feed-badges.js` + `POST /api/company/badges` for inline rating pills on LinkedIn cards.

## Another job site

**[JOB_SITES.md](./JOB_SITES.md)** — `JobSiteModule`, `index.js`, `manifest.json`, build.

**Detect job** / re-inject in `background.js` is LinkedIn-specific until generalized (noted in JOB_SITES.md).

## Layout preview

Serve `extension/` and open `sidepanel.html` in a normal tab for mock UI (no extension APIs).

## Key files

| File | Role |
|------|------|
| `manifest.json` | Extension name, permissions, content scripts |
| `src/job-sites/` | Pluggable job detectors |
| `dist/content.js` | Built content script |
| `background.js` | Active job, inject, side panel |
| `sidepanel.js` | Panel UI |
| `settings.js` | `JASettings.apiFetch()` |
| `options.html` | Settings / API configuration |

License: [../LICENSE](../LICENSE) (non-commercial).