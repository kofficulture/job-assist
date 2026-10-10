# Job Diligence Chrome Extension & Next.js Backend

A due diligence copilot for job seekers on LinkedIn, displaying employee ratings (Glassdoor & AmbitionBox) and layoff signals directly on job listings.

## Project Structure

```
job-assist/
├── backend/
│   ├── .env.local          <-- Add your API keys and credentials here
│   ├── .env.example        <-- Reference environment variables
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
