# Data sources (Job Assist)

**Job Assist** is **local-first**: you run the backend on your machine with your own [Serper](https://serper.dev) key. The extension author does not host lookups for you.

| Source | Used for | Key / setup |
|--------|-----------|-------------|
| **Serper.dev** | Google SERP → AmbitionBox & Glassdoor ratings | `SERPER_API_KEY` in `backend/.env.local` |
| **Wikidata** | Company typeahead suggestions | Public API, no key |
| **Layoffs.fyi** (CSV mirror) | Historical layoff events | Bundled `backend/data/layoffs.json`; refresh via `npm run build:layoffs` or `POST /api/data/layoffs/refresh` |
| **Google News RSS** | Layoff headline signal | No key; automated fetch from local backend |

**Attribution:** Layoffs.fyi data must be attributed in the UI (included in API payloads).

**Terms:** You are responsible for complying with Serper, Google, Glassdoor, AmbitionBox, and LinkedIn terms when you run this software. This is not legal advice.

**Code license:** [Polyform Noncommercial 1.0.0](./LICENSE) — use and modify for non-commercial purposes only.