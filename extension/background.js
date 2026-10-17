/**
 * Job Diligence Copilot - Background Service Worker (Manifest V3)
 */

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
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'COMPANY_DETECTED') {
    const { companyName, jobTitle, location, jobId } = message.payload;
    console.log(
      `%c[Job Diligence Background]%c Detected company: "${companyName}" | Job: "${jobTitle}" (ID: ${jobId})`,
      'background: #0A66C2; color: white; padding: 2px 6px; border-radius: 3px; font-weight: bold;',
      'color: #059669; font-weight: bold;'
    );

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

  return true;
});
