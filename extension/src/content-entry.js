/**
 * Bundled content script entry (esbuild → dist/content.js).
 * Loads settings.js + feed-badges.js before this file in manifest.json.
 */

import './job-sites/index.js';
import { startJobSiteHost } from './job-sites/host.js';

const hostOptions = {
  fetchBadges(names) {
    const settings = globalThis.JASettings;
    if (!settings?.apiFetch) {
      return Promise.reject(new Error('JASettings is not available'));
    }
    return settings
      .apiFetch('/api/company/badges', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ names })
      })
      .then(async (res) => {
        if (!res.ok) throw new Error('Badge request failed (' + res.status + ')');
        return res.json();
      });
  }
};

startJobSiteHost(hostOptions);