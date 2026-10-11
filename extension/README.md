# Job Diligence Copilot - Chrome Extension (Manifest V3)

This unpacked Chrome extension automatically detects company names, job titles, and locations on LinkedIn job listings in real-time.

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
   /Users/Personal/Desktop/job-assist/extension
   ```
5. The extension **"Job Diligence Copilot - Reviews & Layoff Alerts"** will now appear in your list of active extensions.

---

## How to Test on LinkedIn

1. Open [LinkedIn Jobs](https://www.linkedin.com/jobs/).
2. Search for any role (e.g. `Software Engineer` in your city/region).
3. Click between different job listings in the left-hand column.
4. **Visual Verification:**
   - Look at the bottom-right corner of the page: a floating **Job Diligence Copilot** card will appear, showing the detected **Company Name**, **Role**, and **Location** in real-time.
   - Click the minimize (`−`) button to collapse it into a compact pill, or click to expand.
5. **Console Verification:**
   - Press `Cmd + Option + I` to open Chrome Developer Tools.
   - Go to the **Console** tab.
   - You will see formatted logs whenever you switch jobs:
     ```
     [Job Diligence] Detected Company: "Nielsen" | Title: "..." | Location: "..." | Job ID: "..."
     ```
