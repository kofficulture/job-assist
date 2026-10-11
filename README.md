# Job Diligence Chrome Extension & Next.js Backend

A due diligence copilot for job seekers on LinkedIn, displaying employee ratings (Glassdoor & AmbitionBox) and layoff signals directly on job listings.

## Project Structure

```
job-assist/
├── backend/                <-- Next.js 15 API server (App Router, TypeScript)
│   ├── .env.local          <-- Add your API keys and credentials here
│   ├── .env.example        <-- Reference environment variables
│   ├── app/api/company/
│   │   └── reviews/route.ts <-- GET /api/company/reviews (Milestone 3)
│   ├── lib/
│   │   └── reviews.ts      <-- Serper.dev SERP aggregator + result selection
│   └── scripts/
│       └── verify-setup.mjs <-- Automated connection checker for Milestone 1
└── extension/              <-- Manifest V3 Chrome Extension (Milestone 2)
```

## Milestone 1: Upfront Setup & Verification

1. Open [`backend/.env.local`](backend/.env.local) and enter your credentials:
   - **Google Custom Search API Key & Search Engine ID (`cx`)**
   - **Supabase Project URL & Anon Key**
   - **Upstash Redis REST URL & Token**
2. Run the verification script:
   ```bash
   node backend/scripts/verify-setup.mjs
   ```

## Milestone 2: Chrome Extension & LinkedIn Detection

See [`extension/README.md`](extension/README.md) for loading the unpacked extension and verifying real-time company detection on LinkedIn Jobs.

## Milestone 3: Backend & SERP Review Aggregator

The backend is a Next.js 15 App Router project. It queries Serper.dev (Google SERP API) in a single batched request and extracts the structured rating / review-count rich-snippet data Google surfaces for AmbitionBox and Glassdoor company pages.

```bash
cd backend
npm install
npm run dev          # http://localhost:3000
```

### `GET /api/company/reviews?name=[companyName]`

```bash
curl "http://localhost:3000/api/company/reviews?name=Nielsen"
```

```json
{
  "company": "Nielsen",
  "ambitionBox": { "rating": 3.1, "reviews": 1330, "url": "https://www.ambitionbox.com/overview/nielsen-overview" },
  "glassdoor":   { "rating": 3.0, "reviews": 8245, "url": "https://www.glassdoor.co.in/Reviews/Nielsen-Reviews-E3776.htm" },
  "timestamp": 1791725825821
}
```

- Each platform field is `{ rating, reviews, url }`; all three are `null` when no trustworthy match exists (no fabricated results for unknown companies).
- Result selection (`backend/lib/reviews.ts`) scores every SERP hit instead of taking the first one: canonical company pages (`/overview/<slug>-overview`, `/Reviews/<Name>-Reviews-E<id>.htm`) are preferred, single employee reviews and location/keyword-filtered pages are penalised, and a hit must actually mention the company (token, compact-slug or acronym match, e.g. `TCS`).
- Snippet parsing is only a fallback when structured data is absent, and only accepts *overall* ratings so sub-scores like "work-life balance rating of 3.4" are never reported as the company rating.
- Errors: `400` for a missing/over-long `name`, `502` when Serper fails, `500` when `SERPER_API_KEY` is unset.
- CORS headers are enabled for `/api/*` in `next.config.mjs` so the extension can call the API directly.
