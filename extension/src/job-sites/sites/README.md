# Job site modules

Put one file per job board here (e.g. `indeed.js`).

**Full documentation:** [extension/JOB_SITES.md](../../../JOB_SITES.md) — architecture, `JobSiteModule` API, manifest steps, feed badges, and Detect job limitations.

Quick checklist:

1. Create `your-portal.js` exporting a module (see `../linkedin.js` and `../types.js`).
2. `registerJobSite(yourModule)` in `../index.js`.
3. Add `host_permissions` + `content_scripts.matches` in `manifest.json`.
4. `npm run build` and reload the extension.