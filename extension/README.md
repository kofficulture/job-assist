# Job Diligence Copilot - Chrome Extension (Manifest V3)

This unpacked Chrome extension detects the company on the LinkedIn job you are viewing and shows AmbitionBox and Glassdoor ratings plus layoff status in the Chrome side panel. The same panel can also search any employer by name.

---

## How to Load in Google Chrome

1. Open Google Chrome and navigate to:
   ```
   chrome://extensions
   ```
2. Enable **Developer mode** using the toggle switch in the top-right corner.
3. Click the **Load unpacked** button in the top-left corner.
4. Select the `extension` folder from your local workspace:
   ```
   /Users/Personal/Desktop/job-diligence/extension
   ```
5. The extension **"Job Diligence Copilot - Reviews & Layoff Alerts"** will now appear in your list of active extensions.

---

The backend must be running at `http://localhost:3000` (`cd backend && npm run dev`). The panel calls `GET /api/company/search` while you type and `GET /api/company/diligence` for the selected company.

## How to Test on LinkedIn

1. Click the extension icon. The side panel opens. Nothing is drawn on the LinkedIn page itself.
2. Open [LinkedIn Jobs](https://www.linkedin.com/jobs/) and click between listings.
3. The panel updates to the company name, AmbitionBox and Glassdoor scores (with links), a green / amber / red layoff status, and the date that data was fetched.
4. It does not show a job id or a "live detected" badge.
5. Below the report, **Recently viewed** lists up to five other companies checked today, with both ratings and any layoff flag. The company currently on screen is left out. Clicking a name reloads that company. The same list fills the panel when no job is selected.
6. When the free daily limit is reached, the panel keeps the limit message and the Upgrade button, and still shows **Recently viewed** underneath.

## How to Search Any Company

1. With no job open, or from a report, click the search field and type at least two characters.
2. Company suggestions come from Wikidata. They are free: typing does not call Serper or use a daily lookup.
3. Pick a suggestion to load its reviews and layoffs. Every list also has a **Search the web for “…”** row that runs the typed text directly, which is the only option when nothing matches.
4. A suggestion is a hint, not proof that the company is listed. The panel passes the suggestion's aliases, country, and domain to the diligence request so the right Glassdoor site and Google News edition are used.
5. The search field is also the way back to the idle state: the clear button resets the panel. On a report, the query stays in the compact field, and changing it starts a new search.
6. Search requires the same Google sign-in as a lookup. The first suggestion for a new prefix may take a few seconds; repeated prefixes are cached. The **Searching companies…** row and the result skeletons appear while it works.

The recently viewed list lives only in this browser profile (`chrome.storage.local`, key `jdRecent`). It is never sent to the backend, so it costs no quota and is unaffected by the shared 14-day cache. Up to 20 snapshots are kept for 48 hours.

## Preview Without Chrome

`sidepanel.html` also runs as a normal page when it is not loaded as an extension. Serve the folder and open the page:

```bash
cd extension
python3 -m http.server 4173
# http://localhost:4173/sidepanel.html
```

The **Preview** row at the bottom renders idle search, suggestions, no-match, loading, result, signed-out, quota, and error states with mock data. No backend or sign-in is needed. The harness is inert inside Chrome because the page detects `chrome.runtime.id`.

## Account

The circular profile icon in the panel header opens the account page. It works signed in or signed out and shows the current plan, today's usage, all three plans side by side, a billing region selector, and a Sign out button. Once Pro is active, a **Pro** pill appears beside the icon and the icon itself switches to the filled dark treatment.

1. **Plans.** Free, Monthly, and the 90-day pass are shown with their features. The **Billing region** selector updates the prices: India shows INR, every other region shows USD ($6.99/month or $14.99 for 90 days). The choice is remembered in `chrome.storage.local` (`jdRegion`). A signed-in free user selects a paid plan (the selected row gets a green tick) and clicks **Proceed to payment**.
2. **Checkout.** The billing page opens with the plan and the region already selected. India uses Razorpay (INR); every other country uses Paddle (USD). Pro removes the daily cap and replaces the locked job-list pill with ratings. Once the payment registers, the page shows the current plan with the next billing date for Monthly or the expiry date for the 90-day pass.
3. **Cancel or expire.** A Monthly plan has a **Cancel subscription** button. It cancels at the end of the paid period, so Pro stays active until the displayed date and then the account returns to Free. A 90-day pass simply expires. On sign-in and whenever the side panel or account page opens, the extension syncs the plan; an ended subscription or pass removes the Pro pill automatically.
4. **Sign in with Google.** The backend must be running, and Google sign-in must be enabled in Supabase. A free account can look up 5 companies a day from the side panel, including companies already in the cache. The plans stay visible while signed out.

Prices come from `GET /api/billing/prices?country=XX` in minor units. India reads the live Razorpay plan (cached for 10 minutes) and `RAZORPAY_PASS_AMOUNT_PAISE`; other countries use the Paddle prices. If the request fails, the account page falls back to the USD prices and confirms the INR amount at checkout.

Opening the panel on a page other than a LinkedIn job shows a **Sign in to get started** prompt (create a free account with Google) when no session exists. Once signed in, that state is the idle search screen: the search field, a few example names, the recently viewed list, and the typeahead note.

Reload the LinkedIn tab after updating the extension. A confirmed payment needs no reload: the billing page refreshes the extension, and the side panel, account page, and LinkedIn badges update on their own. The badge row is a fixed height, so the scores appearing do not push the card down again.

Reload the extension on `chrome://extensions` after pulling these files. If the panel stays blank, refresh the LinkedIn tab so the content script is current.
