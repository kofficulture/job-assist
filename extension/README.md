# Job Diligence Copilot - Chrome Extension (Manifest V3)

This unpacked Chrome extension detects the company on the LinkedIn job you are viewing and shows AmbitionBox and Glassdoor ratings plus layoff status in the Chrome side panel.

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

The backend must be running at `http://localhost:3000` (`cd backend && npm run dev`). The panel calls `GET /api/company/diligence`.

## How to Test on LinkedIn

1. Click the extension icon. The side panel opens. Nothing is drawn on the LinkedIn page itself.
2. Open [LinkedIn Jobs](https://www.linkedin.com/jobs/) and click between listings.
3. The panel updates to the company name, AmbitionBox and Glassdoor scores (with links), a green / amber / red layoff status, and the date that data was fetched.
4. It does not show a job id or a "live detected" badge.
5. Below the report, **Recently viewed** lists up to five other companies checked today, with both ratings and any layoff flag. The company currently on screen is left out. Clicking a name reloads that company. The same list fills the panel when no job is selected.
6. When the free daily limit is reached, the panel keeps the limit message and the Upgrade button, and still shows **Recently viewed** underneath.

The recently viewed list lives only in this browser profile (`chrome.storage.local`, key `jdRecent`). It is never sent to the backend, so it costs no quota and is unaffected by the shared 14-day cache. Up to 20 snapshots are kept for 48 hours.

## Account

Right-click the extension icon and choose **Options**.

1. **Sign in with Google.** The backend must be running, and Google sign-in must be enabled in Supabase. A free account can look up 5 companies a day from the side panel.
2. **Upgrade** opens the billing page. India uses Razorpay. Every other country uses Paddle. Pro removes the daily cap and replaces the locked job-list pill with ratings.

Reload the LinkedIn tab after updating the extension, and again after a payment confirms. The badge row is a fixed height, so the scores appearing do not push the card down again.

Reload the extension on `chrome://extensions` after pulling these files. If the panel stays blank, refresh the LinkedIn tab so the content script is current.
