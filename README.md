# Job Diligence Chrome Extension & Next.js Backend

A due diligence copilot for job seekers on LinkedIn, displaying employee ratings (Glassdoor & AmbitionBox) and layoff signals directly on job listings.

## Project Structure

```
job-assist/
├── backend/                <-- Next.js 15 API server (App Router, TypeScript)
│   ├── .env.local          <-- Add your API keys and credentials here
│   ├── .env.example        <-- Reference environment variables
│   ├── app/api/company/
│   │   ├── reviews/route.ts   <-- GET /api/company/reviews (Milestone 3)
│   │   ├── layoffs/route.ts   <-- GET /api/company/layoffs (Milestone 4)
│   │   ├── diligence/route.ts <-- GET /api/company/diligence (Milestone 5)
│   │   ├── search/route.ts    <-- GET /api/company/search (free Wikidata typeahead)
│   │   └── badges/route.ts    <-- POST /api/company/badges (Milestone 7)
│   ├── lib/
│   │   ├── company-name.ts <-- Shared company-name normalisation & matching
│   │   ├── company-search.ts <-- Wikidata typeahead + company filtering
│   │   ├── company-hints.ts <-- Country, domain, and alias hints for a lookup
│   │   ├── reviews.ts      <-- Serper.dev SERP aggregator + result selection
│   │   ├── layoffs.ts      <-- Layoffs.fyi matcher + Google News classifier
│   │   ├── redis.ts        <-- Upstash Redis REST client
│   │   ├── diligence.ts    <-- Combined lookup, 14-day cache, rate limit
│   │   ├── auth.ts         <-- Supabase session check (Milestone 8)
│   │   ├── quota.ts        <-- 5 companies/day, Pro entitlement
│   │   └── billing.ts      <-- Paddle and Razorpay checkout + webhooks
│   ├── data/
│   │   └── layoffs.json    <-- Bundled Layoffs.fyi snapshot (see attribution below)
│   └── scripts/
│       ├── verify-setup.mjs <-- Automated connection checker for Milestone 1
│       └── build-layoffs-dataset.mjs <-- Regenerates data/layoffs.json
└── extension/              <-- Manifest V3 Chrome Extension
    ├── content.js          <-- LinkedIn company detection (no on-page UI)
    ├── background.js       <-- Stores the active job, opens the side panel
    └── sidepanel.html      <-- Company search, reviews, layoffs, last updated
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

## Milestone 4: Layoff Intelligence & News Engine

Combines a historical record with live news to classify layoff risk over a **6-month lookback**.

### `GET /api/company/layoffs?name=[companyName]`

```bash
curl "http://localhost:3000/api/company/layoffs?name=Zomato"
```

```json
{
  "company": "Zomato",
  "status": "CONFIRMED",
  "lookbackDays": 183,
  "summary": "Zomato laid off 250 employees in the last 6 months (latest: 31 Aug 2026), per Layoffs.fyi.",
  "dataset": {
    "attribution": "Data from Layoffs.fyi (https://layoffs.fyi). Free to use with attribution to layoffs.fyi.",
    "snapshotDate": "2026-10-08",
    "matches": [{ "company": "Zomato", "date": "2026-08-31", "laidOff": 250, "percentage": null, "industry": "Food", "location": "Gurugram, Non-U.S.", "country": "India", "stage": "Post-IPO", "source": "https://..." }],
    "olderMatches": [],
    "totalLaidOff": 250,
    "latestDate": "2026-08-31"
  },
  "news": {
    "headlines": [{ "title": "Zomato layoffs reportedly affect 250 Hyderabad support jobs", "publisher": "DQ", "publishedAt": "2026-09-01T07:00:00.000Z", "url": "https://news.google.com/rss/articles/...", "strong": true }],
    "fetchedAt": "2026-10-11T15:40:12.000Z",
    "error": null
  },
  "timestamp": 1791733212000
}
```

**Classification**

| Status | Meaning |
|---|---|
| `CONFIRMED` | A Layoffs.fyi record for this company inside the lookback window. |
| `RECENT_HEADLINES` | No confirmed record, but credible news headlines inside the window (≥1 headline where the company is the subject, or ≥3 weaker mentions). |
| `NONE_REPORTED` | Neither. Older Layoffs.fyi records (outside the window) are returned in `olderMatches` for context but do not affect status. |

**Signal 1 — Layoffs.fyi dataset** (`backend/data/layoffs.json`)

- Bundled snapshot of the public [Layoffs.fyi](https://layoffs.fyi) tracker (Jan 2025 → Oct 2026, ~700 events with source links), via a community CSV mirror that is refreshed daily by GitHub Actions.
- Company matching (`lib/company-name.ts`) strips corporate noise words (`Ltd`, `Pvt`, `Technologies`, `India`, …), then accepts exact, acronym (`TCS` ↔ `Tata Consultancy Services`) and conservative subset matches (`Microsoft India` ↔ `Microsoft`; single tokens must be ≥4 chars).
- Refresh the snapshot with `npm run build:layoffs` (optionally pass a local CSV path or URL).

**Signal 2 — Google News RSS** (`<company> layoffs when:183d`)

Google's matching is loose — a search for "Swiggy layoffs" returns Netflix layoff stories and Swiggy stories about anything — so each headline must pass several filters before it counts:

1. Published inside the window; not a social-media caption (publisher is Instagram/Reddit/…, or title > 180 chars).
2. The publisher suffix Google appends (`… - The Daily Brief by Zerodha`) is stripped so it can't count as a mention.
3. The title must name the company (all significant tokens, compact slug or acronym) **and** contain a layoff keyword (`layoffs`, `laid off`, `job cuts`, `trims workforce`, `retrenchment`, `shuts down`, …).
4. Denials and contrasts are excluded: "focusses on upskilling, **not** job cuts", "**will not** do layoffs", "**plan 80,000 hires** amid layoffs", "layoffs, **yet** … hiring".
5. Remaining headlines are **strong** if the company is one of the first four words of its clause (so "Delhi Wipro employee shares shock of sudden layoff" is strong, but "Oracle Investors Weigh Fresh Wipro Deal Against Layoffs" is not) and the headline is not commentary/legal news (`says`, `warns`, `sues`, `lawsuit`, …); otherwise **weak**.

If the RSS fetch fails, `news.error` is set and the status falls back to the dataset signal alone.

**Verification** (Oct 2026): Intel, Amazon, Zomato, PhonePe, Meta, Google → `CONFIRMED`; Wipro, HDFC Bank, TCS → `RECENT_HEADLINES`; Infosys, Nielsen, Swiggy, Zerodha, Razorpay, Flipkart and a nonexistent company → `NONE_REPORTED`.

### Data attribution

Layoff data is from **[Layoffs.fyi](https://layoffs.fyi)** and is free to use with attribution to layoffs.fyi. The `attribution` string is included in every `/api/company/layoffs` response so the UI can display it alongside the badge.

## Milestone 5: Unified Diligence Endpoint & Redis Cache

`GET /api/company/diligence?name=[companyName]` is the endpoint the extension should call. It runs the review aggregator and the layoff engine in parallel and returns both.

Optional hint parameters disambiguate a company picked from search: `aliases` (comma-separated), `country`, `countryCode` (`ISO 3166-1 alpha-2`), and `domain`. A LinkedIn lookup sends none of them and keeps the historical India-first behaviour. See [Company search outside LinkedIn](#company-search-outside-linkedin).

```bash
curl "http://localhost:3000/api/company/diligence?name=Nielsen"
```

```json
{
  "company": "Nielsen",
  "cached": false,
  "reviews": {
    "ambitionBox": { "rating": 3.1, "reviews": 1330, "url": "https://www.ambitionbox.com/overview/nielsen-overview" },
    "glassdoor":   { "rating": 3.0, "reviews": 8245, "url": "https://www.glassdoor.co.in/Reviews/Nielsen-Reviews-E3776.htm" }
  },
  "layoffs": {
    "status": "NONE_REPORTED",
    "lookbackDays": 183,
    "summary": "No layoffs reported at Nielsen in the last 6 months.",
    "dataset": { "attribution": "Data from Layoffs.fyi (https://layoffs.fyi). ...", "matches": [], "olderMatches": [] },
    "news": { "headlines": [], "error": null }
  },
  "timestamp": 1791733212000
}
```

**Cache.** The payload is stored in Upstash Redis for 14 days. A name with no country hint, or a company in India, uses `diligence:v2:<lowercased name>`, so `Nielsen` and `nielsen` share an entry. A company known to be elsewhere uses `diligence:v3:<lowercased name>:<country code>` because its Glassdoor site and Google News edition differ. A hit returns the stored payload with `cached: true` and does not call Serper or Google News. `timestamp` stays the time the data was fetched. A Google News failure is returned but not cached, so a blip can't pin a dataset-only layoff status for two weeks. Serper failures return `502` and are not cached. If Redis itself is down, the request is served live and nothing is stored.

**Rate limit.** Only cache misses count toward the hourly limit: 30 fresh lookups per IP per hour. Over the limit the endpoint returns `429` with `Retry-After` before any upstream call. Cached lookups stay available (subject to the separate daily free quota). Override the window with `DILIGENCE_FRESH_LIMIT` and `DILIGENCE_FRESH_WINDOW_SECONDS`. The limiter fails open if Redis is unreachable.

**Checked live:** a compiled fresh Nielsen lookup took about 4 seconds (Serper plus Google News; the plan's ~800 ms estimate is faster than this Serper account responds). The next request returned `cached: true` in about 50 ms, and the key's TTL was 14 days. A raw Redis `GET` from this network is 45 ms and up, so the plan's under-30 ms figure needs an Upstash region closer to the server. A third distinct company, with the limit temporarily set to 2, returned `429` while the cached Nielsen lookup still returned `200`.

## Milestone 6: Chrome Side Panel

Clicking the extension icon opens a side panel. As you move between LinkedIn jobs, the content script reports the company and the panel loads `GET /api/company/diligence`.

The panel shows the company name, AmbitionBox and Glassdoor scores (linked to the profile when we have one), a layoff status (green / amber / red) with a short summary, and the date the data was fetched. Job ids and on-page "detected" badges are not shown. The same panel also searches any company by name, whether or not a LinkedIn job is open. See [`extension/README.md`](extension/README.md) for loading it in Chrome.

## Company search outside LinkedIn

The panel's search field uses a two-tier flow: free company suggestions while you type, then the existing diligence lookup only when you pick something. Typing never calls Serper and never spends a daily lookup.

### `GET /api/company/search?q=flip`

```bash
curl -H "Authorization: Bearer $TOKEN" \
  "http://localhost:3000/api/company/search?q=flip"
```

```json
{
  "query": "flip",
  "results": [
    {
      "id": "Q1381966",
      "label": "Flipkart",
      "description": "Indian electronic commerce company",
      "aliases": ["Flipkart India Private Limited", "Flipkart India Pvt. Ltd.", "flipkart.com"],
      "industry": "e-commerce",
      "country": "India",
      "countryCode": "IN",
      "domain": "flipkart.com"
    },
    {
      "id": "Q1168317",
      "label": "Flipboard",
      "description": "social-network aggregation, magazine-format application",
      "aliases": [],
      "industry": null,
      "country": null,
      "countryCode": null,
      "domain": "flipboard.com"
    }
  ]
}
```

- The endpoint is free but requires a signed-in user, because the same panel starts paid lookups. `q` must be 2–80 characters. Missing or invalid input returns `400`; a Wikidata failure returns `502` with `code: "search_unavailable"`; no token returns `401`.
- Suggestions come from Wikidata: `wbsearchentities` finds candidates, `wbgetentities` supplies aliases, country, industry, and website, and a small label lookup resolves the country and industry names. Nothing is written to the diligence cache and the daily quota is untouched.
- Wikidata is a hint, not proof that a company is listed. Results are filtered to organisations: people, albums, films, games, places, proteins, fictional companies, non-profits, and registry shells are dropped, and the English label or an alias must contain the typed text. Search caches live in-process for 10 minutes (2 minutes for an empty result), entities for 24 hours, and labels for 24 hours.
- The client debounces typing by 180 ms. A cold prefix takes about 3–4 seconds because it makes three sequential Wikidata calls; a repeated prefix returns instantly. The panel shows its loading state during the first call.
- There is always a **Search the web for “…”** row, including in the no-match state. Picking a suggestion passes its Wikidata hints to `GET /api/company/diligence`; picking the web row looks up the raw text with no hints.
- Hints make the downstream lookup more accurate: aliases are tried when matching AmbitionBox/Glassdoor results and Layoffs.fyi records, the official domain breaks ties between similarly named companies, the country selects the Glassdoor site (`glassdoor.co.in`, `glassdoor.com`, `glassdoor.co.uk`, …), and the Google News RSS edition (`en-IN`, `en-US`, …) follows the company's country. Non-India lookups use the `diligence:v3` cache key described in Milestone 5.

### Panel states

| State | What it shows |
|---|---|
| Idle | Search field, a few example names, recently viewed companies, and the Wikidata/free-typeahead note. |
| Suggestions | Up to six company rows, then the always-available web-search row. Arrow keys and Enter work. |
| No match | The exact query is kept, with the web-search row as the only lookup path. |
| Loading | The search field keeps the query and shows a spinner; the company header and review/layoff skeletons render immediately. |
| Result | Company name and Wikidata metadata, both ratings, layoff status, Layoffs.fyi records, news headlines, fetch date, and recently viewed. |

## Milestone 7: Pro feed badges

Each job card in the LinkedIn list gets one fixed-height row (22px). Filling that row does not change the card height.

- **Free** (the default): the row reads "Unlock Badges for 25 Jobs". Nothing is fetched.
- **Pro**: the row is `★ 3.8 Amb | ★ 3.7 GD`, plus `⚠ Layoff` when the status is confirmed or recent headlines. A missing score is `– Amb` or `– GD`.

Pro loads badges from `POST /api/company/badges` with `{ "names": ["Nielsen", "Wipro"] }`. The response is the AmbitionBox rating, the Glassdoor rating, and the layoff status, from the same 14-day diligence cache. Cached names return immediately. At most 4 uncached names are fetched per call; the rest come back `pending` and the list asks again. The hourly fresh-lookup limit still applies, and a limited name shows "Limit reached" instead of calling Serper again.

Pro is the paid plan from Milestone 8. Until that payment is confirmed, every card stays on the locked pill and the list does not call the API. New cards from infinite scroll are picked up by the existing list observer. Mutations caused by the badge row itself are ignored, so inserting a badge does not retrigger a scan.

## Milestone 8: Auth, payments, and the daily quota

A lookup now requires a Google sign-in. The extension opens `http://localhost:3000/login`, Supabase completes Google sign-in, and the callback hands the session back to the extension. The options page shows the account. The old Free/Pro switch is gone.

**Free quota.** A signed-in free user can load **5 distinct companies per UTC day**, including companies served from the cache. A second lookup of a company already counted that day is free. The full report still comes back. Over the limit, `429` with `code: "daily_quota"` and no Serper or Google News call. The side panel offers an upgrade. The daily counter fails closed: if Postgres cannot answer, the lookup returns `503`. The older hourly limit (30 fresh lookups per IP) still applies to every plan, including Pro, and still fails open.

**Pro.** A paid plan removes the daily cap and unlocks the job-list badges. The record lives in `public.user_subscriptions` until `period_end`; Redis caches it at `entitlement:v1:<user id>` for five minutes. The side panel and the badges only read that plan.

**Checkout.** The billing page asks for a country, and the account page has a matching **Billing region** selector that shows USD or INR prices. India starts a Razorpay checkout (monthly subscription, or a one-time 90-day order). Every other country starts a Paddle checkout at $6.99 / month or $14.99 for 90 days. Webhooks at `POST /api/billing/paddle` and `POST /api/billing/razorpay` check the signature, then grant Pro. Keys stay empty until the sandbox accounts exist; checkout then returns `503` with `code: "billing_unconfigured"`. Display prices come from `GET /api/billing/prices?country=XX` (minor units). India resolves the live Razorpay plan, cached for 10 minutes, and `RAZORPAY_PASS_AMOUNT_PAISE`; other countries use the Paddle prices. After checkout the billing page polls the account for up to three minutes, then keeps checking on focus, and sends `JD_REFRESH` to the extension. The side panel gains a **Pro** pill, the account page updates, and the LinkedIn badges unlock without a reload. The billing page also shows the current plan with its next billing date (Monthly) or expiry date (90-day pass).

**Cancellation and expiry.** A Monthly subscriber can cancel from the billing page or the extension account page. `POST /api/billing/cancel` calls the provider's cancel-at-period-end API (Razorpay `cancel_at_cycle_end`, Paddle `effective_from: next_billing_period`), and Pro stays active until `periodEnd`; the cancellation is recorded on the entitlement. The 90-day pass has no renewal and cannot be cancelled. On login and whenever the side panel or account page opens, `POST /api/billing/sync` re-checks the provider, restores a still-paid plan, and downgrades an expired subscription or pass to Free so `/api/account` reports Free. The extension writes that Free state to `chrome.storage.local`, so the Pro pill disappears without a manual reset.

Before Google sign-in works, enable the Google provider in Supabase and add `http://localhost:3000/auth/callback` to the redirect allow list. The Google Cloud client uses `https://<project>.supabase.co/auth/v1/callback` as its redirect URI. Sign in opens in a browser tab. When Google returns, that tab hands the session to the extension and the side panel updates.

## Storage: Supabase (system of record) and Redis (cache)

Plan state, the daily quota, result snapshots, and usage events are stored in
Postgres. Redis is only a cache:

| Data | Postgres | Redis |
|---|---|---|
| Current plan, provider ids, period end, cancel flag | `user_subscriptions` (1 row per user) | `entitlement:v1:<user>`, 5 min |
| 5 companies/day ledger | `user_daily_quota` (1 row per user per UTC day) | none |
| Hourly fresh-lookup brake | none | `rl:diligence:v1:<ip>:<window>`, window length |
| Company diligence payload | `company_snapshots` (append-only, 14-day L2) | `diligence:v2:*` / `diligence:v3:*`, 14 days |
| Completed company lookups | `search_events` | none |
| Job listing views | `job_views` | none |
| Billing/account audit | `account_events` | none |

The entitlement cache is deleted on every write (`grant_pro`, `end_pro_at`, `mark_cancel_at_period_end`, `clear_entitlement`). A Redis outage therefore changes nothing: reads fall through to Postgres, and the hourly brake fails open. A Postgres outage fails the daily quota closed with `503`.

**Lookup path.** A company lookup reads Redis first. On a Redis miss it reads the newest snapshot verified within 14 days, serves it, and repopulates Redis (`servedFrom: "postgres_snapshot"`). Only then does it call Serper and Google News (`servedFrom: "fresh"`). Every served payload is hashed (volatile keys excluded) and written to `company_snapshots`; identical content reuses the row and only moves `last_verified_at`. A Google News failure is returned but neither cached nor snapshotted.

**Events.** `GET /api/company/diligence` writes one `search_events` row after a completed lookup, including cache hits, with `entry_point` (`manual_search`, `job_context`, `recent_company`), `served_from`, `plan`, `quota_used`, `latency_ms`, and the snapshot id. Typeahead suggestions never call this route. `POST /api/events/job-views` records portal-agnostic job views (`view_kind` impression/detail/apply_click, `surface` feed/side_panel/job_page) and ignores duplicate `client_event_id` values. Billing changes write `account_events` with ids derived from provider event ids where available, so a replayed webhook is a no-op.

**One-time setup.** Run `backend/supabase/migrations/0001_entitlements_and_quota.sql`, then `0002_events_and_snapshots.sql`, in the Supabase SQL Editor (see `backend/supabase/README.md`). 0001 creates the plan and quota tables and five functions: `grant_pro`, `end_pro_at`, `mark_cancel_at_period_end`, `clear_entitlement`, and `charge_company`. 0002 adds `companies`, `company_snapshots`, `company_rating_snapshots`, `job_portals`, `rating_sources`, `job_views`, `search_events`, and `account_events`. All are executable only by `service_role`.

**Backfill.** After the migration, copy existing Redis plans into Postgres and delete the old cache keys:

```bash
cd backend
node scripts/backfill-entitlements.mjs --dry-run
node scripts/backfill-entitlements.mjs
```

The backfill is safe to re-run; `grant_pro` keeps the later `period_end`.

**Why `charge_company` is a function.** The 5/day rule is "5 distinct companies per UTC day". It is enforced in one `plpgsql` transaction with `select ... for update` on the user's day row, so two simultaneous lookups cannot both take the fifth slot. The company list lives in `user_daily_quota.companies`, which also makes a repeat company free without another query.

## Milestone 9: API layer strengthening

Not started. Milestone 8 requires a Supabase session on the lookup routes, so a call with no token gets `401`. This milestone is the design for callers who never sign in. It should be in place before the API is reachable on the public internet.

**What is exposed today.** The Serper key never leaves the server. A request without a session is rejected before any lookup. The signed-in daily counter fails closed. The hourly per-IP limit still fails open. A shared secret baked into the extension is not a fix: the extension is readable, so the secret would be too.

**Quota.** 5 distinct companies per day. Each allowed lookup returns the full report (both ratings and the layoff status). Nothing inside that report is redacted. A cache hit still counts toward the daily limit, but a second lookup of a company already counted that day is free. Over the limit, `429` with `Retry-After`, and no Serper or Google News call. The inline feed badges in Milestone 7 are a separate gate: free users see a locked pill on the job list, and a paid plan unlocks those badges. That is withheld UI, not a thinner API response.

**Who the 5 belongs to.**

| Caller | Quota key | Notes |
|---|---|---|
| Signed in (Milestone 8) | Supabase user id | Free tier stays at 5/day. A paid plan removes the cap. The server checks the session and ignores any LinkedIn id the client also sends. |
| Not signed in, LinkedIn member id present | Hash of that member id | One LinkedIn account shares one bucket across machines. The raw id is not stored; the Redis key is a hash and it expires with the day. |
| Not signed in, no member id | Client IP | Same 5/day. Covers a script that never opens LinkedIn, and a page where the id could not be read. |

**LinkedIn member id.** The content script reads the logged-in member id from the LinkedIn page (the profile URN already present in the page) and sends it with the diligence request. The server treats it as a label, not as proof. It cannot check that the browser actually owns that account. Someone who writes a loop can send a new id on every call and get a fresh bucket of 5 each time. The id still does the job it is good at: a person using the extension normally, or replaying one captured request, stays inside one account's 5 companies a day. Inventing ids is the gap that Milestone 8 closes, because a Supabase session is checked by the server and a made-up user id is not.

**When Redis is down.** The daily counter fails closed (`503`) so a Redis outage cannot turn into an unlimited Serper bill. Cached responses can still be returned if the cache read itself works. The existing per-IP hourly burst limit stays as a second brake and can keep failing open.

**Review when this is built.** An unsigned request with one member id can load 5 new companies and gets `429` on the 6th. The same company again still returns from cache. A second made-up member id gets its own 5, which is the accepted hole until sign-in exists. A request with no member id is capped at 5 for that IP. No Serper call is made on a rejected request.
