/**
 * Job Diligence Copilot - Content Script
 * Robust LinkedIn Job & Company Detection with Isolated Shadow DOM Indicator
 */

(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Check if extension context is valid (avoids "Extension context invalidated")
  // ---------------------------------------------------------------------------
  function isExtensionValid() {
    return typeof chrome !== 'undefined' && !!chrome.runtime && !!chrome.runtime.id;
  }

  if (!isExtensionValid()) {
    console.warn('[Job Diligence] Extension context not ready or page needs refresh.');
    return;
  }

  console.log(
    '%c[Job Diligence Copilot]%c Initializing LinkedIn Job Detector...',
    'background: #0A66C2; color: #fff; font-weight: bold; padding: 2px 6px; border-radius: 3px;',
    'color: #0A66C2; font-weight: bold;'
  );

  let lastJobKey = null;
  let shadowRoot = null;
  let hostElem = null;
  let isCollapsed = false;
  let currentJobData = null;

  // ---------------------------------------------------------------------------
  // Safe messaging to background worker
  // ---------------------------------------------------------------------------
  function safeSendMessage(message) {
    if (!isExtensionValid()) return;
    try {
      chrome.runtime.sendMessage(message, () => {
        // Suppress chrome.runtime.lastError if background worker didn't respond
        if (chrome.runtime.lastError) {
          // Silent ignore
        }
      });
    } catch (e) {
      // Ignored
    }
  }

  // ---------------------------------------------------------------------------
  // Sanitize extracted strings
  // ---------------------------------------------------------------------------
  function cleanText(text) {
    if (!text) return '';
    return text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  }

  function cleanCompanyName(raw) {
    if (!raw) return '';
    let name = cleanText(raw);

    // Remove any trailing bullet point or location string (e.g., "Nielsen · Bengaluru")
    if (name.includes('·')) name = name.split('·')[0].trim();
    if (name.includes('•')) name = name.split('•')[0].trim();

    // Strip star rating if appended (e.g., "Nielsen 3.8 ★")
    name = name.replace(/\d(\.\d)?\s*★.*$/, '').trim();

    // Remove common action badges if caught in selection
    name = name.replace(/\b(Actively Hiring|Promoted|Easy Apply|Viewed|Reposed|Applied)\b/gi, '').trim();

    // Remove leading/trailing non-alphanumeric noise
    name = name.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '').trim();

    return name;
  }

  // ---------------------------------------------------------------------------
  // Extract Current Job ID
  // ---------------------------------------------------------------------------
  function extractJobId() {
    try {
      const url = new URL(window.location.href);
      const queryId = url.searchParams.get('currentJobId');
      if (queryId) return queryId;

      const pathMatch = url.pathname.match(/\/jobs\/view\/(\d+)/);
      if (pathMatch) return pathMatch[1];

      const activeCard = document.querySelector(
        '.jobs-search-results-list__list-item--active, [data-job-id].active, .job-card-container--active'
      );
      if (activeCard) {
        if (activeCard.dataset.jobId) return activeCard.dataset.jobId;
        if (activeCard.dataset.occludableJobId) return activeCard.dataset.occludableJobId;
      }
    } catch (e) {}
    return null;
  }

  // ---------------------------------------------------------------------------
  // Multi-Strategy Detection Engine
  // ---------------------------------------------------------------------------
  function detectJob() {
    let companyName = '';
    let jobTitle = '';
    let location = '';
    const jobId = extractJobId();

    // -------------------------------------------------------------------------
    // Strategy 1: Active Job Card in the Left List (Fastest & most consistent)
    // -------------------------------------------------------------------------
    let activeCard = null;
    if (jobId) {
      activeCard = document.querySelector(
        `[data-job-id="${jobId}"], [data-occludable-job-id="${jobId}"], li[data-occludable-job-id="${jobId}"]`
      );
    }

    if (!activeCard) {
      activeCard = document.querySelector(
        '.jobs-search-results-list__list-item--active, .jobs-search-results__list-item--active, .job-card-container--active, li.active[data-job-id]'
      );
    }

    if (activeCard) {
      // Company in card
      const cardCompanyEl = activeCard.querySelector(
        '.job-card-container__primary-description, .artdeco-entity-lockup__subtitle, a[href*="/company/"], span.job-card-container__primary-description'
      );
      if (cardCompanyEl && cardCompanyEl.textContent.trim()) {
        companyName = cleanCompanyName(cardCompanyEl.textContent);
      }

      // Title in card
      const cardTitleEl = activeCard.querySelector(
        '.job-card-list__title, .artdeco-entity-lockup__title, strong, a[class*="job-title"]'
      );
      if (cardTitleEl && cardTitleEl.textContent.trim()) {
        jobTitle = cleanText(cardTitleEl.textContent);
      }

      // Location in card
      const cardLocEl = activeCard.querySelector(
        '.job-card-container__metadata-wrapper, li[class*="metadata"], .artdeco-entity-lockup__caption'
      );
      if (cardLocEl && cardLocEl.textContent.trim()) {
        location = cleanText(cardLocEl.textContent);
      }
    }

    // -------------------------------------------------------------------------
    // Strategy 2: Right-hand Job Details Container (Top Card)
    // -------------------------------------------------------------------------
    const rightDetails = document.querySelector(
      '.jobs-search__job-details, .jobs-details__main-content, .scaffold-layout__detail, .job-view-layout, main'
    );

    if (rightDetails) {
      // If company wasn't found in card, inspect the right pane
      if (!companyName) {
        const rightCompanySelectors = [
          'a.job-details-jobs-unified-top-card__company-name',
          '.job-details-jobs-unified-top-card__company-name a',
          '.job-details-jobs-unified-top-card__company-name',
          '.jobs-unified-top-card__company-name a',
          '.jobs-unified-top-card__company-name',
          '.job-details-jobs-unified-top-card__primary-description-container a[href*="/company/"]',
          '.jobs-unified-top-card__primary-description a[href*="/company/"]',
          'a[href*="/company/"]',
          '[data-tracking-control-name*="company_name"]',
          '[data-tracking-control-name*="org-name"]'
        ];

        for (const sel of rightCompanySelectors) {
          const el = rightDetails.querySelector(sel);
          if (el && el.textContent.trim()) {
            const candidate = cleanCompanyName(el.textContent);
            if (candidate && candidate.length > 1 && !candidate.toLowerCase().includes('linkedin')) {
              companyName = candidate;
              break;
            }
          }
        }
      }

      // Title in right pane
      if (!jobTitle) {
        const rightTitleSelectors = [
          'h1.job-details-jobs-unified-top-card__job-title',
          'h1.jobs-unified-top-card__job-title',
          '.job-details-jobs-unified-top-card h1',
          '.jobs-unified-top-card h1',
          'h1.t-24.t-bold',
          'h1'
        ];
        for (const sel of rightTitleSelectors) {
          const el = rightDetails.querySelector(sel);
          if (el && el.textContent.trim()) {
            jobTitle = cleanText(el.textContent);
            break;
          }
        }
      }

      // Location in right pane
      if (!location) {
        const rightLocSelectors = [
          '.job-details-jobs-unified-top-card__primary-description-container span.tvm__text',
          '.jobs-unified-top-card__bullet',
          '.job-details-jobs-unified-top-card__bullet'
        ];
        for (const sel of rightLocSelectors) {
          const el = rightDetails.querySelector(sel);
          if (el && el.textContent.trim() && !el.textContent.includes('·')) {
            location = cleanText(el.textContent);
            break;
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // Strategy 3: JSON-LD Schema on Page (fallback for standalone job pages)
    // -------------------------------------------------------------------------
    if (!companyName) {
      try {
        const jsonLdScripts = document.querySelectorAll('script[type="application/ld+json"]');
        for (const script of jsonLdScripts) {
          const data = JSON.parse(script.textContent);
          if (data && data['@type'] === 'JobPosting') {
            if (data.hiringOrganization && data.hiringOrganization.name) {
              companyName = cleanCompanyName(data.hiringOrganization.name);
            }
            if (!jobTitle && data.title) jobTitle = cleanText(data.title);
            if (!location && data.jobLocation?.address?.addressLocality) {
              location = cleanText(data.jobLocation.address.addressLocality);
            }
            if (companyName) break;
          }
        }
      } catch (e) {}
    }

    if (!companyName) return null;

    return {
      companyName,
      jobTitle: jobTitle || 'Job Title',
      location: location || 'Location Not Specified',
      jobId: jobId || 'N/A'
    };
  }

  // ---------------------------------------------------------------------------
  // Shadow DOM Visual Indicator Component
  // ---------------------------------------------------------------------------
  function initShadowHost() {
    if (hostElem) return;

    hostElem = document.createElement('div');
    hostElem.id = 'job-diligence-copilot-root';
    hostElem.style.cssText = 'all: initial; display: block !important; position: fixed !important; z-index: 2147483647 !important; bottom: 24px !important; right: 24px !important; pointer-events: auto !important;';
    
    const mountTarget = document.body || document.documentElement;
    if (mountTarget) {
      mountTarget.appendChild(hostElem);
    }

    shadowRoot = hostElem.attachShadow({ mode: 'open' });

    // Inject isolated styles
    const style = document.createElement('style');
    style.textContent = `
      @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap');
      :host {
        font-family: 'Inter', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
        color: #0f172a;
        box-sizing: border-box;
        -webkit-font-smoothing: antialiased;
        -moz-osx-font-smoothing: grayscale;
      }
      *, *::before, *::after {
        box-sizing: inherit;
        font-family: 'Inter', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      }
      .card {
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 12px;
        box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.25), 0 8px 10px -6px rgba(0, 0, 0, 0.15);
        width: 260px;
        overflow: hidden;
        transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
        font-size: 13px;
        line-height: 1.4;
      }
      .card.collapsed {
        width: auto;
        border-radius: 9999px;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.2);
      }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        background: #0A66C2;
        color: #ffffff;
        padding: 9px 14px;
        cursor: pointer;
      }
      .brand {
        display: flex;
        align-items: center;
        gap: 8px;
        font-weight: 700;
        font-size: 12px;
        letter-spacing: 0.02em;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #10B981;
        box-shadow: 0 0 8px #10B981;
        animation: pulse 2s infinite;
      }
      @keyframes pulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.6; transform: scale(1.15); }
      }
      .actions {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .btn {
        background: rgba(255, 255, 255, 0.2);
        border: none;
        color: #fff;
        border-radius: 4px;
        padding: 2px 7px;
        font-size: 12px;
        cursor: pointer;
        line-height: 1;
      }
      .btn:hover {
        background: rgba(255, 255, 255, 0.35);
      }
      .body {
        padding: 12px 14px;
        background: #ffffff;
      }
      .field {
        margin-bottom: 8px;
      }
      .label {
        font-size: 10px;
        text-transform: uppercase;
        font-weight: 700;
        color: #64748b;
        letter-spacing: 0.04em;
        margin-bottom: 2px;
      }
      .company-name {
        font-size: 16px;
        font-weight: 800;
        color: #0A66C2;
        word-break: break-word;
      }
      .role-title {
        font-size: 12px;
        color: #1e293b;
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .loc-text {
        font-size: 11px;
        color: #64748b;
      }
      .waiting-box {
        padding: 10px 0;
        color: #64748b;
        font-size: 12px;
        text-align: center;
        line-height: 1.5;
      }
      .footer {
        margin-top: 10px;
        padding-top: 8px;
        border-top: 1px solid #f1f5f9;
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 10px;
        color: #94a3b8;
      }
      .badge {
        background: #ECFDF5;
        color: #059669;
        font-weight: 700;
        padding: 2px 6px;
        border-radius: 4px;
        font-size: 10px;
      }
    `;
    shadowRoot.appendChild(style);

    const container = document.createElement('div');
    container.id = 'container';
    shadowRoot.appendChild(container);
  }

  function renderUI(job) {
    initShadowHost();
    const container = shadowRoot.querySelector('#container');
    if (!container) return;

    if (isCollapsed) {
      container.innerHTML = `
        <div class="card collapsed">
          <div class="header" id="jd-toggle" title="Click to expand">
            <div class="brand">
              <span class="dot"></span>
              <span>${job ? escapeHtml(job.companyName) : 'Job Diligence'}</span>
            </div>
          </div>
        </div>
      `;
    } else {
      container.innerHTML = `
        <div class="card">
          <div class="header" id="jd-header">
            <div class="brand">
              <span class="dot"></span>
              <span>Job Diligence Copilot</span>
            </div>
            <div class="actions">
              <button class="btn" id="jd-collapse" title="Minimize">−</button>
            </div>
          </div>
          <div class="body">
            ${
              job
                ? `
              <div class="field">
                <div class="label">Detected Company</div>
                <div class="company-name">${escapeHtml(job.companyName)}</div>
              </div>
              <div class="footer">
                <span class="badge">LIVE DETECTED</span>
                <span>Job ID: ${escapeHtml(job.jobId)}</span>
              </div>
            `
                : `
              <div class="waiting-box">
                🔍 <strong>Ready & Listening</strong><br>
                Click any job listing in the left list to inspect company details.
              </div>
            `
            }
          </div>
        </div>
      `;
    }

    // Attach listeners inside shadow DOM
    const toggleEl = shadowRoot.querySelector('#jd-toggle');
    if (toggleEl) {
      toggleEl.onclick = () => {
        isCollapsed = false;
        renderUI(currentJobData);
      };
    }

    const collapseBtn = shadowRoot.querySelector('#jd-collapse');
    if (collapseBtn) {
      collapseBtn.onclick = (e) => {
        e.stopPropagation();
        isCollapsed = true;
        renderUI(currentJobData);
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
  // Processing Detected Job
  // ---------------------------------------------------------------------------
  function processDetection() {
    if (!isExtensionValid()) {
      return;
    }

    // Only operate when on LinkedIn jobs pages
    if (!window.location.pathname.includes('/jobs')) {
      if (hostElem) hostElem.style.display = 'none';
      return;
    } else {
      if (hostElem) {
        hostElem.style.display = 'block';
        if (document.body && !document.body.contains(hostElem)) {
          document.body.appendChild(hostElem);
        }
      }
    }

    const job = detectJob();
    if (!job) {
      // If we don't have a job yet, ensure the initial UI is visible
      if (!currentJobData) {
        renderUI(null);
      }
      return;
    }

    currentJobData = job;

    const jobKey = `${job.jobId}::${job.companyName}`;
    if (jobKey === lastJobKey) return;
    lastJobKey = jobKey;

    console.log(
      `%c[Job Diligence]%c Detected Company: %c${job.companyName}%c | Role: %c${job.jobTitle}%c | Loc: %c${job.location}%c | ID: %c${job.jobId}`,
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

    safeSendMessage({
      type: 'COMPANY_DETECTED',
      payload: job
    });

    renderUI(job);
  }

  // ---------------------------------------------------------------------------
  // Trigger Listeners: Throttled MutationObserver & Click Delegation
  // ---------------------------------------------------------------------------

  let debounceTimer = null;
  function scheduleCheck(delay = 100) {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      processDetection();
    }, delay);
  }

  // 1. Initial render & check
  renderUI(null);
  scheduleCheck(150);
  scheduleCheck(600);
  scheduleCheck(1500);

  // 2. Click delegation on job cards
  document.addEventListener(
    'click',
    (e) => {
      const card = e.target.closest(
        '.jobs-search-results__list-item, .job-card-container, [data-job-id], li[data-occludable-job-id]'
      );
      if (card) {
        // Immediate extract attempt from clicked card element
        const companyEl = card.querySelector(
          '.job-card-container__primary-description, .artdeco-entity-lockup__subtitle, a[href*="/company/"]'
        );
        if (companyEl && companyEl.textContent.trim()) {
          const cName = cleanCompanyName(companyEl.textContent);
          if (cName) {
            const titleEl = card.querySelector('.job-card-list__title, strong, h3');
            currentJobData = {
              companyName: cName,
              jobTitle: titleEl ? cleanText(titleEl.textContent) : 'Role',
              location: 'Active Job',
              jobId: card.dataset.jobId || card.dataset.occludableJobId || 'Active'
            };
            renderUI(currentJobData);
          }
        }
        scheduleCheck(100);
        scheduleCheck(400);
        scheduleCheck(900);
      }
    },
    true
  );

  // 3. MutationObserver limited to jobs containers
  const observer = new MutationObserver(() => {
    scheduleCheck(200);
  });

  function startObserver() {
    const target =
      document.querySelector('.scaffold-layout__list-detail, .jobs-search-two-pane, main') || document.body;
    if (target) {
      observer.observe(target, { childList: true, subtree: true });
    }
  }

  startObserver();

  // 4. URL changes (SPA Navigation)
  let lastHref = location.href;
  setInterval(() => {
    if (!isExtensionValid()) {
      observer.disconnect();
      return;
    }
    if (location.href !== lastHref) {
      lastHref = location.href;
      scheduleCheck(100);
      scheduleCheck(500);
    }
  }, 400);
})();
