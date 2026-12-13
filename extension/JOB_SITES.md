# Adding a job-board detector (like LinkedIn)

Job Assist detects **which company** you are viewing on a job site, then loads a company report in the side panel (via `GET /api/company/diligence`). Each board is a small **plugin** under `src/job-sites/`. LinkedIn is the reference implementation in [`src/job-sites/linkedin.js`](src/job-sites/linkedin.js).

## How detection flows

```text
Page load (content script)
       │
       ▼
 registerJobSite modules in index.js ──► activeJobSiteModule() (first matches())
       │
       ▼
 startJobSiteHost() in host.js
       │
       ├── detectActiveJob() on timer / DOM changes / URL change
       ├── optional: click handler on job cards (faster feedback)
       └── COMPANY_DETECTED ──► background ──► side panel + chrome.storage.activeJob

User clicks "Detect job" in panel
       │
       ▼
 background injects scripts if needed ──► DETECT_JOB_NOW ──► forceDetect() in host.js
```

The backend is **not** involved in detection—only in lookups after a company name is known.

## The `JobSiteModule` contract

Defined in [`src/job-sites/types.js`](src/job-sites/types.js). Required fields:

| Field | Purpose |
|-------|---------|
| `id` | Short stable id (e.g. `"linkedin"`), stored on detected jobs as `portal`. |
| `name` | Human label for logs. |
| `matches()` | Return `true` when this module owns the current origin (hostname check). |
| `detectActiveJob()` | Return a `DetectedJob` or `null` by reading the DOM / JSON-LD / URL. |

`DetectedJob` shape:

```javascript
{
  companyName: string,  // required — drives diligence
  jobTitle: string,
  location: string,
  jobId: string,
  portal: string        // usually same as module id
}
```

Recommended optional fields:

| Field | Purpose |
|-------|---------|
| `isActiveContext()` | Narrow detection to job pages only (LinkedIn uses `/jobs` in the path). If false, the host skips polling and `forceDetect` returns `not_jobs_page`. |
| `clickCardSelector` | CSS selector for job list cards. |
| `onCardClick(card, helpers)` | Publish a job immediately when user clicks a card (`helpers.publish`, `cleanCompanyName`, `cleanText` from [`text.js`](src/job-sites/text.js)). |
| `observerRoot()` | DOM subtree to watch with `MutationObserver` (smaller than `document.body` = less noise). |
| `ignoreMutation(mutation)` | Skip observer churn from your own UI (e.g. rating badge slots). |
| `feed` | Inline rating pills on list cards — see **Feed badges** below. |

**Registry:** [`registry.js`](src/job-sites/registry.js) picks the **first** registered module whose `matches()` is true. Register more-specific modules before generic ones.

## Step-by-step: new portal

### 1. Create the module file

Example skeleton (`src/job-sites/sites/indeed.js`):

```javascript
import { cleanCompanyName, cleanText } from '../text.js';

const PORTAL = 'indeed';

function detectActiveJob() {
  // TODO: read selected job panel + list selection for this site
  const companyEl = document.querySelector('…');
  if (!companyEl?.textContent?.trim()) return null;

  return {
    companyName: cleanCompanyName(companyEl.textContent),
    jobTitle: cleanText(document.querySelector('…')?.textContent || 'Job Title'),
    location: cleanText(document.querySelector('…')?.textContent || 'Location Not Specified'),
    jobId: new URL(location.href).searchParams.get('jk') || 'N/A',
    portal: PORTAL
  };
}

/** @type {import('../types.js').JobSiteModule} */
export const indeedJobs = {
  id: PORTAL,
  name: 'Indeed',

  matches() {
    return /(^|\.)indeed\.com$/i.test(window.location.hostname);
  },

  isActiveContext() {
    return /\/viewjob|\/jobs/.test(location.pathname);
  },

  detectActiveJob,

  clickCardSelector: '.job_seen_beacon, .tapItem',
  onCardClick(card, { publish, cleanCompanyName: cleanName, cleanText: clean }) {
    const companyEl = card.querySelector('…');
    if (!companyEl) return;
    const companyName = cleanName(companyEl.textContent);
    if (!companyName) return;
    publish({
      companyName,
      jobTitle: clean(card.querySelector('…')?.textContent || 'Role'),
      location: 'Active Job',
      jobId: card.dataset.jk || 'Active',
      portal: PORTAL
    });
  },

  observerRoot() {
    return document.querySelector('#jobsearch-JapanPage, main') || document.body;
  }
};
```

Use [`linkedin.js`](src/job-sites/linkedin.js) for real patterns: job id from URL, active list item, right-hand detail pane, and `application/ld+json` `JobPosting` fallback.

### 2. Register the module

In [`src/job-sites/index.js`](src/job-sites/index.js):

```javascript
import { indeedJobs } from './sites/indeed.js';

registerJobSite(linkedInJobs);
registerJobSite(indeedJobs);
```

### 3. Update `manifest.json`

1. **`host_permissions`** — origin pattern for the site (e.g. `*://*.indeed.com/*`).
2. **`content_scripts[0].matches`** — same pattern so Chrome injects `settings.js`, `feed-badges.js`, and `dist/content.js` on page load.

Without both, the script never runs (or **Detect job** injection will fail).

### 4. Build and reload

```bash
cd extension
npm run build          # or npm run build:watch
```

Reload the extension on `chrome://extensions`, then reload an open tab on that job site (or use **Detect job** on LinkedIn today; see below).

### 5. Verify

1. Open DevTools on the job tab → Console. You should see `[Job Assist] Job site: <Your name>`.
2. Select different listings; the side panel should switch company names.
3. Optional: `chrome.runtime.sendMessage` from the page context won’t work—test via the panel or background.

## Writing `detectActiveJob()`

Practical checklist:

1. **Stable company name** — prefer dedicated company links or structured data over free-text blurbs.
2. **Selected vs hovered job** — many sites highlight one card; mirror that CSS state.
3. **SPA navigation** — the host resets when `location.href` changes; still handle in-page selection without URL changes via `MutationObserver` and click handlers.
4. **Cleaning** — always run names through `cleanCompanyName()` (strips “Actively hiring”, extra whitespace, etc.).
5. **Return `null`** when unsure — avoid firing diligence on garbage strings.

## Feed badges (optional)

LinkedIn list cards can show compact rating pills. If your module exports `feed`:

```javascript
feed: {
  cardSelector: '.job-card-container',
  companyFromCard(card) { /* return company string */ },
  ignoreMutation(mutation) { /* optional */ }
}
```

The host calls `JAFeed.create()` when `feed` is present ([`host.js`](src/job-sites/host.js)). Badges batch-call `POST /api/company/badges` on your local backend.

## “Detect job” button and script injection

Today [`background.js`](background.js) is **LinkedIn-oriented**:

- `DETECT_LINKEDIN_JOB` only targets tabs whose URL contains `linkedin.com` and `/jobs`.
- On extension update, it re-injects into open LinkedIn Jobs tabs.

The content side is already **generic**: any loaded module responds to `DETECT_JOB_NOW` via [`host.js`](src/job-sites/host.js).

To support another site’s manual detect:

1. Generalize `pickLinkedInJobsTab()` → e.g. pick the active tab whose URL matches **any** registered module’s origin/path rules (or the last tab that sent `COMPANY_DETECTED`).
2. Rename or alias the side-panel message (`DETECT_JOB` vs `DETECT_LINKEDIN_JOB`).
3. Add `reinject*Tabs()` for that origin in `onInstalled`.

Passive detection (observers + clicks) works for new modules **without** background changes, as long as `manifest.json` injects the content script.

## File map

| File | Role |
|------|------|
| `src/content-entry.js` | Esbuild entry → imports `index.js` + `startJobSiteHost()` |
| `src/job-sites/index.js` | Register built-in and community modules |
| `src/job-sites/registry.js` | `registerJobSite`, `activeJobSiteModule` |
| `src/job-sites/host.js` | Observers, clicks, `forceDetect`, `COMPANY_DETECTED` |
| `src/job-sites/text.js` | `cleanText`, `cleanCompanyName` |
| `src/job-sites/linkedin.js` | Reference module |
| `background.js` | `activeJob` storage, inject scripts, detect-on-active-tab |
| `dist/content.js` | Built output (do not edit by hand) |

## Contributing a new module

- Keep selectors and comments in one file per portal so LinkedIn churn does not break other sites.
- Do not scrape or automate applications; detection should read only what the user already sees.
- Respect the site’s Terms of Service; this project is for **personal, non-commercial** use ([LICENSE](../LICENSE)).

Open a PR with the module, manifest matches, and a short note in this file’s **Supported portals** list when you add one.

### Supported portals

| Portal | Module | Notes |
|--------|--------|--------|
| LinkedIn Jobs | `linkedin.js` | `/jobs` paths; Detect job + re-inject supported |