/**
 * Job Diligence Copilot - Background Service Worker (Manifest V3)
 */

importScripts('session.js');

function trustedAccountPage(sender) {
  const origin = sender?.origin || '';
  return origin === 'http://localhost:3000' || origin === 'http://127.0.0.1:3000';
}

function enableSidePanel() {
  if (!chrome.sidePanel?.setPanelBehavior) return;
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((error) => {
    console.warn('[Job Diligence] Could not enable side panel on icon click:', error);
  });
}

enableSidePanel();

chrome.runtime.onInstalled.addListener((details) => {
  console.log('[Job Diligence] Extension installed / updated:', details.reason);
  enableSidePanel();
  chrome.storage.local.remove('jdPlan');
});

chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  if (!trustedAccountPage(sender) || !message || typeof message.type !== 'string') return;

  if (message.type === 'JD_AUTH') {
    JDSession.save(message).then((ok) => sendResponse({ ok }));
    return true;
  }

  if (message.type === 'JD_GET_SESSION') {
    JDSession.accessToken().then((accessToken) => sendResponse({ accessToken }));
    return true;
  }

  if (message.type === 'JD_REFRESH') {
    JDSession.syncAccount().then((account) => sendResponse({ account }));
    return true;
  }
});

// Listen for messages from content scripts
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'COMPANY_DETECTED') {
    const { companyName, jobTitle, location, jobId } = message.payload;
    console.log(
      `%c[Job Diligence Background]%c Detected company: "${companyName}" | Job: "${jobTitle}" (ID: ${jobId})`,
      'background: #0A66C2; color: white; padding: 2px 6px; border-radius: 3px; font-weight: bold;',
      'color: #059669; font-weight: bold;'
    );

    // Save current active job metadata for side panel / popup
    chrome.storage.local.set({
      activeJob: {
        companyName,
        jobTitle,
        location,
        jobId,
        updatedAt: Date.now()
      }
    });

    sendResponse({ status: 'ACKNOWLEDGED', companyName });
  }

  return true; // Keep channel open for async response
});
