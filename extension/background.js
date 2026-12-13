/**
 * Job Assist — background service worker (Manifest V3)
 */

const CONTENT_SCRIPT_FILES = ['settings.js', 'feed-badges.js', 'dist/content.js'];

/** Last LinkedIn tab that reported a job (fallback when side panel steals focus). */
let lastLinkedInTabId = null;

function enableSidePanel() {
  if (!chrome.sidePanel?.setPanelBehavior) return;
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((error) => {
    console.warn('[Job Assist] Could not enable side panel on icon click:', error);
  });
}

enableSidePanel();

async function pingContentScript(tabId) {
  try {
    const resp = await chrome.tabs.sendMessage(tabId, { type: 'JA_PING' });
    return Boolean(resp?.ok);
  } catch {
    return false;
  }
}

async function ensureContentScripts(tabId) {
  if (await pingContentScript(tabId)) return true;
  await chrome.scripting.executeScript({
    target: { tabId },
    files: CONTENT_SCRIPT_FILES
  });
  return pingContentScript(tabId);
}

async function detectJobOnTab(tabId) {
  const ready = await ensureContentScripts(tabId);
  if (!ready) return { ok: false, reason: 'inject_failed' };
  try {
    return await chrome.tabs.sendMessage(tabId, { type: 'DETECT_JOB_NOW', force: true });
  } catch (error) {
    console.warn('[Job Assist] DETECT_JOB_NOW failed:', error);
    return { ok: false, reason: 'inject_failed' };
  }
}

function isLinkedInJobsUrl(url) {
  if (!url || !url.includes('linkedin.com')) return false;
  try {
    return new URL(url).pathname.includes('/jobs');
  } catch {
    return url.includes('/jobs');
  }
}

async function pickLinkedInJobsTab() {
  const tryQuery = async (queryInfo) => {
    const tabs = await chrome.tabs.query(queryInfo);
    const tab = tabs[0];
    if (tab?.id && isLinkedInJobsUrl(tab.url)) return tab;
    return null;
  };

  let tab =
    (await tryQuery({ active: true, lastFocusedWindow: true })) ||
    (await tryQuery({ active: true, currentWindow: true }));

  if (!tab?.id && lastLinkedInTabId) {
    try {
      const remembered = await chrome.tabs.get(lastLinkedInTabId);
      if (remembered?.id && isLinkedInJobsUrl(remembered.url)) tab = remembered;
    } catch {
      lastLinkedInTabId = null;
    }
  }

  if (!tab?.id) {
    const linkedInTabs = (await chrome.tabs.query({ url: ['*://*.linkedin.com/*'] })).filter((t) =>
      isLinkedInJobsUrl(t.url)
    );
    if (linkedInTabs.length === 1) {
      tab = linkedInTabs[0];
    } else if (linkedInTabs.length > 1) {
      linkedInTabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
      tab = linkedInTabs[0];
    }
  }

  return tab;
}

async function detectOnActiveTab() {
  const tab = await pickLinkedInJobsTab();
  if (!tab?.id) return { ok: false, reason: 'not_jobs_tab' };
  try {
    return await detectJobOnTab(tab.id);
  } catch (error) {
    console.warn('[Job Assist] detectOnActiveTab failed:', error);
    return { ok: false, reason: 'inject_failed' };
  }
}

async function reinjectLinkedInJobsTabs() {
  const tabs = await chrome.tabs.query({ url: ['*://*.linkedin.com/*'] });
  for (const tab of tabs) {
    if (!tab.id || !isLinkedInJobsUrl(tab.url)) continue;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: CONTENT_SCRIPT_FILES
      });
    } catch {
      /* restricted or unloaded tab */
    }
  }
}

chrome.runtime.onInstalled.addListener((details) => {
  console.log('[Job Assist] Extension installed / updated:', details.reason);
  enableSidePanel();
  chrome.storage.local.get(['jaApiBase', 'jdApiBase', 'jaRecent', 'jdRecent'], (data) => {
    const patch = {};
    if (!data.jaApiBase && data.jdApiBase) patch.jaApiBase = data.jdApiBase;
    if (!data.jaRecent && data.jdRecent) patch.jaRecent = data.jdRecent;
    if (Object.keys(patch).length) chrome.storage.local.set(patch);
  });
  chrome.storage.local.remove(['jdSession', 'jdAccount', 'jdPlan', 'jdRegion']);
  if (details.reason === 'update' || details.reason === 'install') {
    reinjectLinkedInJobsTabs().catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'DETECT_LINKEDIN_JOB') {
    detectOnActiveTab()
      .then((result) => sendResponse(result))
      .catch((error) => {
        console.warn('[Job Assist] DETECT_LINKEDIN_JOB failed:', error);
        sendResponse({ ok: false, reason: 'inject_failed' });
      });
    return true;
  }

  if (message?.type === 'COMPANY_DETECTED' && message.payload) {
    if (sender.tab?.id) lastLinkedInTabId = sender.tab.id;
    const { companyName, jobTitle, location, jobId } = message.payload;
    console.log(
      `%c[Job Assist]%c Detected company: "${companyName}" | Job: "${jobTitle}" (ID: ${jobId})`,
      'background: #0A66C2; color: white; padding: 2px 6px; border-radius: 3px; font-weight: bold;',
      'color: #059669; font-weight: bold;'
    );

    const activeJob = {
      companyName,
      jobTitle,
      location,
      jobId,
      updatedAt: Date.now()
    };

    chrome.storage.local.set({ activeJob });
    chrome.runtime.sendMessage({ type: 'COMPANY_DETECTED', payload: activeJob }).catch(() => {});
    sendResponse({ status: 'ACKNOWLEDGED', companyName });
    return true;
  }

  return false;
});