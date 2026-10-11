/**
 * Job Diligence Copilot - Content Script
 * Extracts active company name, job title, and location on LinkedIn jobs pages.
 */

(function () {
  'use strict';

  console.log(
    '%c[Job Diligence Copilot]%c LinkedIn Content Script Active',
    'background: #0A66C2; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 3px;',
    'color: #0A66C2; font-weight: bold;'
  );

  let lastJobKey = null;
  let indicatorElem = null;
  let isIndicatorCollapsed = false;

  // ---------------------------------------------------------------------------
  // Helper: Sanitize extracted company name
  // ---------------------------------------------------------------------------
  function cleanCompanyName(raw) {
    if (!raw) return '';
    let name = raw.trim();

    // Remove any trailing bullet point or location string (e.g., "Nielsen · Bengaluru")
    if (name.includes('·')) {
      name = name.split('·')[0].trim();
    }
    if (name.includes('•')) {
      name = name.split('•')[0].trim();
    }

    // Remove trailing star rating (e.g., "Nielsen 3.8 ★")
    name = name.replace(/\d(\.\d)?\s*★.*$/, '').trim();

    // Remove newline characters and collapse excess spaces
    name = name.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();

    // Strip common generic badges
    name = name.replace(/\b(Actively Hiring|Promoted|Easy Apply)\b/gi, '').trim();

    return name;
  }

  // ---------------------------------------------------------------------------
  // Helper: Extract current job ID from URL or DOM
  // ---------------------------------------------------------------------------
  function extractJobId() {
    const url = new URL(window.location.href);
    const queryId = url.searchParams.get('currentJobId');
    if (queryId) return queryId;

    // Check pathname: /jobs/view/1234567890/
    const match = url.pathname.match(/\/jobs\/view\/(\d+)/);
    if (match) return match[1];

    // Check active card in DOM
    const activeCard = document.querySelector('.jobs-search-results-list__list-item--active, [data-job-id].active');
    if (activeCard && activeCard.dataset.jobId) return activeCard.dataset.jobId;

    return null;
  }

  // ---------------------------------------------------------------------------
  // Core Detection: Extract active job details from the right-hand panel
  // ---------------------------------------------------------------------------
  function extractActiveJob() {
    // 1. Try finding company name across common LinkedIn top-card selectors
    const companySelectors = [
      // Modern unified top card
      '.job-details-jobs-unified-top-card__company-name a',
      '.job-details-jobs-unified-top-card__company-name',
      '.job-details-jobs-unified-top-card__primary-description-container a[href*="/company/"]',
      '.jobs-unified-top-card__company-name a',
      '.jobs-unified-top-card__company-name',
      '.jobs-unified-top-card__primary-description a[href*="/company/"]',
      // Data tracking attributes
      'a[data-tracking-control-name*="topcard-org-name"]',
      'a[data-tracking-control-name*="topcard_org_name"]',
      // General top-card company link
      '.job-details-jobs-unified-top-card a[href*="/company/"]',
      '.jobs-unified-top-card a[href*="/company/"]',
      '.jobs-details a[href*="/company/"]'
    ];

    let rawCompany = '';
    for (const selector of companySelectors) {
      const el = document.querySelector(selector);
      if (el && el.textContent.trim()) {
        rawCompany = el.textContent;
        break;
      }
    }

    const companyName = cleanCompanyName(rawCompany);
    if (!companyName) return null;

    // 2. Extract Job Title
    const titleSelectors = [
      'h1.job-details-jobs-unified-top-card__job-title',
      'h1.jobs-unified-top-card__job-title',
      '.job-details-jobs-unified-top-card h1',
      '.jobs-unified-top-card h1',
      'h1.t-24.t-bold',
      '.jobs-details h1'
    ];

    let jobTitle = '';
    for (const selector of titleSelectors) {
      const el = document.querySelector(selector);
      if (el && el.textContent.trim()) {
        jobTitle = el.textContent.trim().replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ');
        break;
      }
    }

    // 3. Extract Location
    const locationSelectors = [
      '.job-details-jobs-unified-top-card__primary-description-container span.tvm__text',
      '.jobs-unified-top-card__bullet',
      '.job-details-jobs-unified-top-card__bullet',
      '.job-details-jobs-unified-top-card__primary-description-container span'
    ];

    let location = '';
    for (const selector of locationSelectors) {
      const el = document.querySelector(selector);
      if (el && el.textContent.trim() && !el.textContent.includes('·') && !el.textContent.includes('ago')) {
        location = el.textContent.trim();
        break;
      }
    }

    const jobId = extractJobId();

    return {
      companyName,
      jobTitle: jobTitle || 'Job Title',
      location: location || 'Location Not Specified',
      jobId: jobId || 'N/A'
    };
  }

  // ---------------------------------------------------------------------------
  // Emit Detection & Update Visual UI Indicator
  // ---------------------------------------------------------------------------
  function handleDetectedJob(job) {
    if (!job) return;

    // Avoid duplicate emissions for the exact same job
    const currentKey = `${job.jobId}::${job.companyName}`;
    if (currentKey === lastJobKey) return;
    lastJobKey = currentKey;

    // Rich Console Output
    console.log(
      `%c[Job Diligence]%c Detected Company: %c${job.companyName}%c | Title: %c${job.jobTitle}%c | Location: %c${job.location}%c | Job ID: %c${job.jobId}`,
      'background: #0A66C2; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 3px;',
      'color: #334155; font-weight: bold;',
      'color: #059669; font-weight: bold; font-size: 13px;',
      'color: #334155;',
      'color: #2563EB; font-weight: 500;',
      'color: #334155;',
      'color: #64748b;',
      'color: #334155;',
      'color: #7c3aed;'
    );

    // Notify background worker
    try {
      chrome.runtime.sendMessage({
        type: 'COMPANY_DETECTED',
        payload: job
      });
    } catch (err) {
      // Extension context might be invalidated if reloaded
    }

    // Update floating on-page indicator
    renderIndicator(job);
  }

  // ---------------------------------------------------------------------------
  // On-page Visual Indicator (Lets user verify detection without console)
  // ---------------------------------------------------------------------------
  function renderIndicator(job) {
    if (!indicatorElem) {
      indicatorElem = document.createElement('div');
      indicatorElem.id = 'job-diligence-indicator';
      document.body.appendChild(indicatorElem);
    }

    if (isIndicatorCollapsed) {
      indicatorElem.className = 'jd-collapsed';
      indicatorElem.innerHTML = `
        <div class="jd-header" id="jd-toggle-header" title="Click to expand Job Diligence">
          <div class="jd-brand">
            <span class="jd-status-dot"></span>
            <span>${escapeHtml(job.companyName)}</span>
          </div>
        </div>
      `;
    } else {
      indicatorElem.className = '';
      indicatorElem.innerHTML = `
        <div class="jd-header">
          <div class="jd-brand">
            <span class="jd-status-dot"></span>
            <span>Job Diligence Copilot</span>
          </div>
          <button class="jd-toggle-btn" id="jd-collapse-btn" title="Minimize">−</button>
        </div>
        <div class="jd-body">
          <div class="jd-field-row">
            <span class="jd-field-label">Active Company</span>
            <span class="jd-company-value">${escapeHtml(job.companyName)}</span>
          </div>
          <div class="jd-field-row">
            <span class="jd-field-label">Role</span>
            <span class="jd-job-value">${escapeHtml(job.jobTitle)}</span>
          </div>
          <div class="jd-field-row">
            <span class="jd-field-label">Location</span>
            <span class="jd-location-value">${escapeHtml(job.location)}</span>
          </div>
          <div class="jd-footer">
            <span class="jd-badge">LIVE DETECTED</span>
            <span>ID: ${escapeHtml(job.jobId)}</span>
          </div>
        </div>
      `;
    }

    // Event listeners for toggle
    const collapseBtn = document.getElementById('jd-collapse-btn');
    if (collapseBtn) {
      collapseBtn.onclick = (e) => {
        e.stopPropagation();
        isIndicatorCollapsed = true;
        renderIndicator(job);
      };
    }

    const toggleHeader = document.getElementById('jd-toggle-header');
    if (toggleHeader) {
      toggleHeader.onclick = () => {
        isIndicatorCollapsed = false;
        renderIndicator(job);
      };
    }
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ---------------------------------------------------------------------------
  // Detection Triggers: URL change, DOM Mutation, Click events
  // ---------------------------------------------------------------------------

  let debounceTimer = null;
  function triggerDetection(delay = 150) {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      const job = extractActiveJob();
      if (job) handleDetectedJob(job);
    }, delay);
  }

  // 1. Observer for dynamic DOM updates (right details pane loading)
  const observer = new MutationObserver(() => {
    triggerDetection(120);
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true
  });

  // 2. Click listener on left feed job cards
  document.addEventListener(
    'click',
    (e) => {
      const card = e.target.closest('.jobs-search-results__list-item, .job-card-container, [data-job-id]');
      if (card) {
        // Immediate check followed by staggered checks to catch async DOM update
        triggerDetection(80);
        triggerDetection(300);
        triggerDetection(700);
      }
    },
    true
  );

  // 3. Listen to URL changes (SPA history API)
  let lastHref = location.href;
  setInterval(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      triggerDetection(150);
      triggerDetection(500);
    }
  }, 350);

  // 4. Initial triggers
  triggerDetection(300);
  triggerDetection(1000);
  triggerDetection(2500);
})();
